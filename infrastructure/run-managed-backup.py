#!/usr/bin/env python3
"""Nightly managed backup runner. Default checks local config only; --run is explicit.

Owns only its marked, exact /32 TCP22 NSG rules. No instance mutation or live restore.
"""
import argparse
from datetime import datetime, timezone
import fcntl
import hashlib
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import re
import signal
import subprocess
import sys
import time
import urllib.request
import uuid

CONFIG = Path.home() / '.config' / 'reeknee'
OCI_CONFIG = Path.home() / '.config' / 'oci-free-claimer' / 'oci-config'
MARKER = 'reeknee-backup-owned:'
spec = importlib.util.spec_from_file_location('managed_backup_policy', Path(__file__).with_name('managed-backups.py'))
policy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(policy)


class RunnerError(Exception):
    def __init__(self, code):
        self.code = code
        super().__init__(code)


def require(condition, code):
    if not condition:
        raise RunnerError(code)


def validate_target(target):
    require(isinstance(target, dict) and target.get('version') == 1, 'TARGET_INVALID')
    for field in ('region', 'compartmentId', 'instanceId', 'networkSecurityGroupId'):
        require(isinstance(target.get(field), str) and 1 <= len(target[field]) <= 255 and not any(c.isspace() for c in target[field]), 'TARGET_INVALID')
    require(target.get('expectedDisplayName') == 'always-free-arm' and target.get('sshPort') == 22, 'TARGET_INVALID')
    require(public_ipv4(target.get('expectedPublicIp')) == '129.154.239.50', 'TARGET_IP_MISMATCH')
    # Existing helper has a pinned SSH destination; target config cannot redirect it elsewhere.
    return target


def public_ipv4(value):
    try:
        address = ipaddress.ip_address(value)
        require(address.version == 4 and address.is_global, 'PUBLIC_IPV4_INVALID')
        return str(address)
    except (TypeError, ValueError):
        raise RunnerError('PUBLIC_IPV4_INVALID') from None


def target_fingerprint(target):
    return hashlib.sha256(json.dumps(target, sort_keys=True, separators=(',', ':')).encode()).hexdigest()


def current_public_ipv4():
    class NoRedirect(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, *args, **kwargs):
            return None
    opener = urllib.request.build_opener(NoRedirect)
    values = []
    for url in ('https://api.ipify.org', 'https://checkip.amazonaws.com'):
        with opener.open(urllib.request.Request(url, headers={'User-Agent': 'ReeKnee-Backup/1'}), timeout=10) as response:
            require(response.status == 200, 'PUBLIC_IPV4_UNAVAILABLE')
            value = response.read(65)
            require(len(value) <= 64, 'PUBLIC_IPV4_INVALID')
            values.append(public_ipv4(value.decode('ascii').strip()))
    require(values[0] == values[1], 'PUBLIC_IPV4_DISAGREEMENT')
    return values[0]


def rule_matches(rule, source, description=None):
    tcp = rule.get('tcp_options') or {}
    ports = tcp.get('destination_port_range') or {}
    return (rule.get('direction') == 'INGRESS' and rule.get('protocol') == '6'
            and rule.get('source_type') == 'CIDR_BLOCK' and rule.get('source') == source
            and rule.get('is_stateless') is False and ports.get('min') == 22 and ports.get('max') == 22
            and tcp.get('source_port_range') is None and rule.get('is_valid') is not False
            and (description is None or rule.get('description') == description))


class OCIBackend:
    """Small SDK boundary; all calls explicitly disable automatic retries."""
    def __init__(self, target):
        import oci
        self.oci = oci
        policy.private_file(OCI_CONFIG)  # Check file type/permissions without logging contents.
        config = oci.config.from_file(str(OCI_CONFIG))
        require(config.get('region') == target['region'] and isinstance(config.get('tenancy'), str)
                and config['tenancy'].startswith('ocid1.tenancy.')
                and ('expectedTenancyId' not in target or config['tenancy'] == target['expectedTenancyId']), 'OCI_CONFIG_MISMATCH')
        options = {'timeout': (5, 15), 'retry_strategy': oci.retry.NoneRetryStrategy()}
        self.compute = oci.core.ComputeClient(config, **options)
        self.network = oci.core.VirtualNetworkClient(config, **options)
        self.target = target

    def all_pages(self, method, *args, **kwargs):
        return self.oci.pagination.list_call_get_all_results(method, *args, **kwargs).data

    def verify(self):
        t = self.target
        instance = self.compute.get_instance(t['instanceId']).data
        region = self.oci.regions.REGIONS_SHORT_NAMES.get(instance.region, instance.region)
        require(instance.id == t['instanceId'] and instance.compartment_id == t['compartmentId'] and region == t['region']
                and instance.lifecycle_state == 'RUNNING' and instance.display_name == t['expectedDisplayName']
                and instance.shape == 'VM.Standard.A1.Flex', 'INSTANCE_MISMATCH')
        nsg = self.network.get_network_security_group(t['networkSecurityGroupId']).data
        require(nsg.id == t['networkSecurityGroupId'] and nsg.compartment_id == t['compartmentId'] and nsg.lifecycle_state == 'AVAILABLE', 'NSG_MISMATCH')
        attachments = self.all_pages(self.compute.list_vnic_attachments, t['compartmentId'], instance_id=t['instanceId'])
        matching = []
        for attachment in attachments:
            if attachment.instance_id != t['instanceId'] or attachment.lifecycle_state != 'ATTACHED':
                continue
            vnic = self.network.get_vnic(attachment.vnic_id).data
            if vnic.public_ip == t['expectedPublicIp']:
                require(vnic.lifecycle_state == 'AVAILABLE' and t['networkSecurityGroupId'] in (vnic.nsg_ids or []), 'VNIC_MISMATCH')
                subnet = self.network.get_subnet(vnic.subnet_id).data
                require(subnet.vcn_id == nsg.vcn_id and subnet.compartment_id == t['compartmentId'], 'VCN_MISMATCH')
                matching.append(vnic.id)
        require(len(matching) == 1, 'PUBLIC_IP_ATTACHMENT_MISMATCH')

    def rules(self):
        rows = self.all_pages(self.network.list_network_security_group_security_rules, self.target['networkSecurityGroupId'])
        return [self.oci.util.to_dict(row) for row in rows]

    def add(self, source, description):
        models = self.oci.core.models
        details = models.AddNetworkSecurityGroupSecurityRulesDetails(security_rules=[models.AddSecurityRuleDetails(
            direction='INGRESS', protocol='6', source_type='CIDR_BLOCK', source=source, is_stateless=False,
            description=description, tcp_options=models.TcpOptions(destination_port_range=models.PortRange(min=22, max=22)))])
        response = self.network.add_network_security_group_security_rules(self.target['networkSecurityGroupId'], details)
        return [self.oci.util.to_dict(row) for row in response.data.security_rules]

    def remove(self, identifiers):
        details = self.oci.core.models.RemoveNetworkSecurityGroupSecurityRulesDetails(security_rule_ids=identifiers)
        self.network.remove_network_security_group_security_rules(self.target['networkSecurityGroupId'], details)


class OwnedIngress:
    def __init__(self, config, target, backend):
        self.path = config / 'backup-owned-ingress.json'
        self.target = target
        self.backend = backend

    def save(self, state):
        policy.private_write(self.path, json.dumps(state).encode())

    def read(self):
        if not self.path.exists():
            require(not self.path.is_symlink(), 'INGRESS_STATE_INVALID')
            return None
        try:
            state = json.loads(policy.private_file(self.path))
            require(state['version'] == 1 and state['targetFingerprint'] == target_fingerprint(self.target), 'INGRESS_STATE_TARGET_MISMATCH')
            require(state['phase'] in ('creating', 'owned') and re.fullmatch(re.escape(MARKER) + '[a-f0-9]{32}', state['description']), 'INGRESS_STATE_INVALID')
            require(state['source'] == public_ipv4(state['source'].removesuffix('/32')) + '/32', 'INGRESS_STATE_INVALID')
            require(isinstance(state['ownedRuleIds'], list) and len(state['ownedRuleIds']) <= 25 and all(isinstance(value, str) and re.fullmatch('[A-Za-z0-9._:-]{1,255}', value) for value in state['ownedRuleIds']), 'INGRESS_STATE_INVALID')
            require(state['phase'] == 'creating' or bool(state['ownedRuleIds']), 'INGRESS_STATE_INVALID')
            return state
        except RunnerError:
            raise
        except Exception:
            raise RunnerError('INGRESS_STATE_INVALID') from None

    def cleanup(self):
        state = self.read()
        if state is None:
            return
        rules = self.backend.rules()
        if state['phase'] == 'creating':
            # A response could have been lost after successful creation. The unique marker
            # was durably written before the request; discover and persist IDs before removal.
            discovered = [rule for rule in rules if rule.get('description') == state['description']]
            require(discovered and all(rule_matches(rule, state['source'], state['description']) and rule.get('id') for rule in discovered), 'INGRESS_CREATION_UNCERTAIN')
            state['ownedRuleIds'] = [rule['id'] for rule in discovered]
            state['phase'] = 'owned'
            self.save(state)
        by_id = {rule.get('id'): rule for rule in rules}
        present = [identifier for identifier in state['ownedRuleIds'] if identifier in by_id]
        require(all(rule_matches(by_id[identifier], state['source'], state['description']) for identifier in present), 'INGRESS_RULE_CHANGED')
        if present:
            self.backend.remove(present)
            remaining = {rule.get('id') for rule in self.backend.rules()}
            require(not any(identifier in remaining for identifier in present), 'INGRESS_CLEANUP_UNCONFIRMED')
        self.path.unlink()

    def acquire(self, public_ip):
        require(self.read() is None, 'INGRESS_CLEANUP_PENDING')
        source = public_ipv4(public_ip) + '/32'
        if any(rule_matches(rule, source) for rule in self.backend.rules()):
            return 'borrowed'  # Never recorded as owned and never removed.
        state = {'version': 1, 'targetFingerprint': target_fingerprint(self.target), 'phase': 'creating',
                 'description': MARKER + uuid.uuid4().hex, 'source': source, 'ownedRuleIds': []}
        self.save(state)
        created = self.backend.add(source, state['description'])
        require(len(created) == 1 and all(rule_matches(rule, source, state['description']) and rule.get('id') for rule in created), 'INGRESS_CREATION_UNCERTAIN')
        state['ownedRuleIds'] = [rule['id'] for rule in created]
        state['phase'] = 'owned'
        self.save(state)
        require(all(any(rule.get('id') == identifier and rule_matches(rule, source, state['description']) for rule in self.backend.rules()) for identifier in state['ownedRuleIds']), 'INGRESS_CREATION_UNCONFIRMED')
        return 'owned'


def run_process(arguments, timeout, env=None):
    process = subprocess.Popen(arguments, stdout=subprocess.PIPE, stderr=subprocess.PIPE, start_new_session=True, env=env)
    try:
        stdout, _ = process.communicate(timeout=timeout)
        require(process.returncode == 0, 'SUBPROCESS_FAILED')
        return stdout
    except BaseException:
        # Timeout/interruption must also stop pg_dump/ssh children, not orphan them.
        try:
            os.killpg(process.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        process.communicate()
        raise


def docker_ready(run=run_process):
    require(run(['docker', 'inspect', '--format', '{{.State.Running}}', 'reeknee-postgres'], 15).strip() == b'true', 'DOCKER_NOT_READY')
    run(['docker', 'exec', 'reeknee-postgres', 'pg_isready', '-U', 'reeknee', '-d', 'reeknee'], 15)


def managed_step(command, remaining, run=run_process):
    require(remaining > 0, 'RUN_TIMEOUT')
    arguments = [sys.executable, str(Path(__file__).with_name('managed-backups.py')), command]
    if command == 'prune':
        arguments.append('--apply')
    result = json.loads(run(arguments, remaining))
    if command == 'create':
        require(result.get('restoreVerified') is True and result.get('deletionScrubVerified') is True and result.get('retentionDays') == 30, 'BACKUP_NOT_VERIFIED')
        return {'backupCreated': True}
    require(result.get('applied') is True and isinstance(result.get('expired'), list), 'PRUNE_NOT_CONFIRMED')
    return {'pruneApplied': True, 'expiredBackups': len(result['expired'])}


def perform_run(config, target, backend, get_ip=current_public_ipv4, ready=docker_ready, step=managed_step, clock=time.monotonic, deadline=None):
    started = clock()
    deadline = deadline if deadline is not None else started + 600
    work_deadline = min(started + 540, deadline - 45)
    status = {'version': 1, 'startedAt': datetime.now(timezone.utc).isoformat(), 'success': False,
              'phase': 'verify_target', 'backupCreated': False, 'pruneApplied': False, 'cleanupPending': False}
    ingress = OwnedIngress(config, target, backend)
    try:
        backend.verify()
        status['phase'] = 'recover_cleanup'
        ingress.cleanup()
        status['phase'] = 'docker_ready'
        ready()  # Never create new ingress before local restore infrastructure is ready.
        status['phase'] = 'acquire_ingress'
        ingress.acquire(get_ip())
        status['phase'] = 'backup'
        status.update(step('create', work_deadline - clock()))
        status['phase'] = 'prune'
        status.update(step('prune', work_deadline - clock()))
        status['success'] = True
    except Exception as error:
        status['errorCode'] = error.code if isinstance(error, RunnerError) else ('RUN_TIMEOUT' if isinstance(error, (TimeoutError, subprocess.TimeoutExpired)) else 'OPERATION_FAILED')
    finally:
        try:
            # Re-verify before any cleanup mutation; target changes fail closed.
            if ingress.path.exists() or ingress.path.is_symlink():
                require(clock() < deadline - 1, 'RUN_TIMEOUT')
                backend.verify()
                ingress.cleanup()
        except Exception:
            status['success'] = False
            status['cleanupPending'] = True
            status['cleanupErrorCode'] = 'INGRESS_CLEANUP_REQUIRED'
        status['finishedAt'] = datetime.now(timezone.utc).isoformat()
        status['durationSeconds'] = round(clock() - started, 1)
        if status['success']:
            status['phase'] = 'complete'
        policy.private_write(config / 'backup-last-status.json', json.dumps(status, indent=2).encode())
    return status


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--run', action='store_true', help='Perform the reviewed backup, temporary ingress and retention workflow')
    args = parser.parse_args()
    config = CONFIG
    target = validate_target(json.loads(policy.private_file(config / 'backup-target.json')))
    if not args.run:
        print(json.dumps({'configurationValid': True, 'networkAccessed': False}))
        return 0
    fd = os.open(config / 'backup-run.lock', os.O_CREAT | os.O_RDWR | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, 'w') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            print(json.dumps({'success': False, 'errorCode': 'ALREADY_RUNNING'}))
            return 2
        def interrupted(signum, frame):
            raise TimeoutError() if signum == signal.SIGALRM else InterruptedError()
        for signum in (signal.SIGTERM, signal.SIGINT, signal.SIGALRM):
            signal.signal(signum, interrupted)
        signal.alarm(600)
        deadline = time.monotonic() + 600
        try:
            status = perform_run(config, target, OCIBackend(target), deadline=deadline)
        except Exception:
            status = {'version': 1, 'success': False, 'phase': 'setup', 'errorCode': 'RUNNER_SETUP_FAILED',
                      'finishedAt': datetime.now(timezone.utc).isoformat(),
                      'cleanupPending': (config / 'backup-owned-ingress.json').exists()}
            policy.private_write(config / 'backup-last-status.json', json.dumps(status, indent=2).encode())
        finally:
            signal.alarm(0)
        print(json.dumps(status))
        return 0 if status['success'] else 1


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception:
        # Never expose OCI error bodies, child stderr, identity IDs, keys or dump data.
        print(json.dumps({'success': False, 'errorCode': 'RUNNER_SETUP_FAILED'}))
        sys.exit(1)
