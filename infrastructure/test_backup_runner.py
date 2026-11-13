import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from types import SimpleNamespace as S

spec = importlib.util.spec_from_file_location('backup_runner', Path(__file__).with_name('run-managed-backup.py'))
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


def target():
    return {'version': 1, 'region': 'test-region-1', 'compartmentId': 'synthetic-compartment',
            'instanceId': 'synthetic-instance', 'networkSecurityGroupId': 'synthetic-nsg',
            'expectedDisplayName': 'always-free-arm', 'expectedPublicIp': '129.154.239.50', 'sshPort': 22}


def rule(identifier='borrowed', source='8.8.8.8/32', description='unrelated'):
    return {'id': identifier, 'direction': 'INGRESS', 'protocol': '6', 'source_type': 'CIDR_BLOCK',
            'source': source, 'description': description, 'is_stateless': False, 'is_valid': True,
            'tcp_options': {'destination_port_range': {'min': 22, 'max': 22}}}


class Backend:
    def __init__(self, rules=None):
        self.items = rules or []
        self.calls = []
        self.add_error = None
        self.remove_error = False
        self.verify_error = False
    def verify(self):
        self.calls.append('verify')
        if self.verify_error:
            raise runner.RunnerError('INSTANCE_MISMATCH')
    def rules(self):
        self.calls.append('list')
        return [dict(value) for value in self.items]
    def add(self, source, description):
        self.calls.append('add')
        if self.add_error == 'before':
            raise RuntimeError('secret OCI body')
        new = rule('owned', source, description)
        self.items.append(new)
        if self.add_error == 'after':
            raise RuntimeError('lost response with token')
        return [new]
    def remove(self, identifiers):
        self.calls.append(('remove', identifiers))
        if self.remove_error:
            raise RuntimeError('sensitive error')
        self.items = [value for value in self.items if value['id'] not in identifiers]


class RunnerTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.config = Path(self.temp.name)
        self.target = target()
        self.steps = []

    def step(self, command, remaining):
        self.assertGreater(remaining, 0)
        self.steps.append(command)
        return {'backupCreated': True} if command == 'create' else {'pruneApplied': True, 'expiredBackups': 0}

    def execute(self, backend, **kwargs):
        return runner.perform_run(self.config, self.target, backend, get_ip=lambda: '8.8.8.8', ready=lambda: None, step=self.step, **kwargs)

    def test_borrowed_rule_is_never_recorded_or_removed(self):
        backend = Backend([rule()])
        result = self.execute(backend)
        self.assertTrue(result['success'])
        self.assertNotIn('add', backend.calls)
        self.assertFalse(any(isinstance(call, tuple) for call in backend.calls))
        self.assertFalse((self.config / 'backup-owned-ingress.json').exists())
        self.assertEqual(self.steps, ['create', 'prune'])

    def test_only_owned_exact_rule_removed_and_private_status_contains_no_identifiers(self):
        backend = Backend([rule('other-ip', '1.1.1.1/32')])
        result = self.execute(backend)
        self.assertTrue(result['success'])
        self.assertEqual([value['id'] for value in backend.items], ['other-ip'])
        self.assertIn(('remove', ['owned']), backend.calls)
        status = self.config / 'backup-last-status.json'
        self.assertEqual(status.stat().st_mode & 0o777, 0o600)
        serialized = status.read_text()
        for sensitive in ['synthetic-instance', 'synthetic-nsg', '8.8.8.8', 'other-ip', 'owned', 'secret']:
            self.assertNotIn(sensitive, serialized)

    def test_backup_failure_still_cleans_up_and_never_prunes(self):
        backend = Backend()
        def failing(command, remaining):
            self.steps.append(command)
            raise RuntimeError('token and health text must not be logged')
        result = runner.perform_run(self.config, self.target, backend, get_ip=lambda: '8.8.8.8', ready=lambda: None, step=failing)
        self.assertFalse(result['success'])
        self.assertFalse(result['cleanupPending'])
        self.assertEqual(self.steps, ['create'])
        self.assertEqual(backend.items, [])
        self.assertNotIn('health', json.dumps(result))

    def test_add_response_lost_is_discovered_by_marker_and_removed(self):
        backend = Backend([rule()])
        backend.items[0]['source'] = '1.1.1.1/32'
        backend.add_error = 'after'
        result = self.execute(backend)
        self.assertFalse(result['success'])
        self.assertFalse(result['cleanupPending'])
        self.assertEqual([value['id'] for value in backend.items], ['borrowed'])
        self.assertEqual(self.steps, [])

    def test_uncertain_add_without_observable_rule_blocks_next_run(self):
        backend = Backend()
        backend.add_error = 'before'
        result = self.execute(backend)
        self.assertTrue(result['cleanupPending'])
        path = self.config / 'backup-owned-ingress.json'
        self.assertEqual(path.stat().st_mode & 0o777, 0o600)
        self.assertEqual(json.loads(path.read_text())['phase'], 'creating')
        backend.add_error = None
        backend.calls.clear()
        result = self.execute(backend)
        self.assertTrue(result['cleanupPending'])
        self.assertNotIn('add', backend.calls)
        self.assertEqual(self.steps, [])

    def test_pending_owned_cleanup_recovered_before_new_rule(self):
        backend = Backend()
        ingress = runner.OwnedIngress(self.config, self.target, backend)
        ingress.acquire('8.8.8.8')
        backend.calls.clear()
        result = self.execute(backend)
        self.assertTrue(result['success'])
        self.assertLess(backend.calls.index(('remove', ['owned'])), backend.calls.index('add'))

    def test_changed_owned_rule_is_not_removed(self):
        backend = Backend()
        ingress = runner.OwnedIngress(self.config, self.target, backend)
        ingress.acquire('8.8.8.8')
        backend.items[0]['source'] = '0.0.0.0/0'
        backend.calls.clear()
        result = self.execute(backend)
        self.assertTrue(result['cleanupPending'])
        self.assertFalse(any(isinstance(call, tuple) for call in backend.calls))
        self.assertEqual(self.steps, [])

    def test_removed_owned_rule_cleanup_is_idempotent(self):
        backend = Backend()
        ingress = runner.OwnedIngress(self.config, self.target, backend)
        ingress.acquire('8.8.8.8')
        backend.items = []
        ingress.cleanup()
        ingress.cleanup()
        self.assertFalse(ingress.path.exists())

    def test_target_change_and_invalid_target_fail_closed(self):
        backend = Backend()
        ingress = runner.OwnedIngress(self.config, self.target, backend)
        ingress.acquire('8.8.8.8')
        changed = {**self.target, 'networkSecurityGroupId': 'different'}
        with self.assertRaises(runner.RunnerError):
            runner.OwnedIngress(self.config, changed, backend).cleanup()
        with self.assertRaises(runner.RunnerError):
            runner.validate_target({**self.target, 'expectedPublicIp': '1.1.1.1'})
        with self.assertRaises(runner.RunnerError):
            runner.public_ipv4('127.0.0.1')
        self.assertEqual(runner.validate_target(self.target), self.target)

    def test_docker_failure_or_wrong_instance_never_adds_ingress(self):
        backend = Backend()
        def not_ready():
            raise runner.RunnerError('DOCKER_NOT_READY')
        result = runner.perform_run(self.config, self.target, backend, get_ip=lambda: '8.8.8.8', ready=not_ready, step=self.step)
        self.assertEqual(result['errorCode'], 'DOCKER_NOT_READY')
        self.assertNotIn('add', backend.calls)
        backend.verify_error = True
        result = self.execute(backend)
        self.assertEqual(result['errorCode'], 'INSTANCE_MISMATCH')
        self.assertNotIn('add', backend.calls)

    def test_cleanup_failure_is_persisted_and_recovered(self):
        backend = Backend()
        backend.remove_error = True
        result = self.execute(backend)
        self.assertFalse(result['success'])
        self.assertTrue(result['backupCreated'])
        self.assertTrue(result['cleanupPending'])
        self.assertTrue((self.config / 'backup-owned-ingress.json').exists())
        backend.remove_error = False
        result = self.execute(backend)
        self.assertTrue(result['success'])

    def test_timeout_kills_process_group_and_does_not_print_child_output(self):
        with self.assertRaises(subprocess.TimeoutExpired):
            runner.run_process([sys.executable, '-c', 'import time;print("sensitive");time.sleep(5)'], 0.05)

    def test_existing_rule_must_match_exactly_before_borrowing(self):
        for altered in [rule(source='0.0.0.0/0'), {**rule(), 'protocol': 'all'}, {**rule(), 'is_stateless': True}]:
            self.assertFalse(runner.rule_matches(altered, '8.8.8.8/32'))
        self.assertTrue(runner.rule_matches(rule(), '8.8.8.8/32'))

    def test_absolute_deadline_leaves_cleanup_journal_instead_of_more_network_calls(self):
        backend = Backend()
        elapsed = [0]
        def timeout(command, remaining):
            elapsed[0] = 600
            raise TimeoutError()
        result = runner.perform_run(self.config, self.target, backend, get_ip=lambda: '8.8.8.8', ready=lambda: None,
                                    step=timeout, clock=lambda: elapsed[0])
        self.assertTrue(result['cleanupPending'])
        self.assertFalse(any(isinstance(call, tuple) for call in backend.calls))
        self.assertTrue((self.config / 'backup-owned-ingress.json').exists())

    def test_sdk_verification_checks_actual_instance_ip_region_and_nsg_attachment(self):
        t = self.target
        instance = S(id=t['instanceId'], compartment_id=t['compartmentId'], region=t['region'],
                     lifecycle_state='RUNNING', display_name='always-free-arm', shape='VM.Standard.A1.Flex')
        nsg = S(id=t['networkSecurityGroupId'], compartment_id=t['compartmentId'], lifecycle_state='AVAILABLE', vcn_id='vcn')
        attachment = S(instance_id=t['instanceId'], lifecycle_state='ATTACHED', vnic_id='vnic')
        vnic = S(id='vnic', public_ip=t['expectedPublicIp'], lifecycle_state='AVAILABLE', nsg_ids=[t['networkSecurityGroupId']], subnet_id='subnet')
        subnet = S(vcn_id='vcn', compartment_id=t['compartmentId'])
        backend = object.__new__(runner.OCIBackend)
        backend.target = t
        backend.oci = S(regions=S(REGIONS_SHORT_NAMES={}))
        backend.compute = S(get_instance=lambda _: S(data=instance), list_vnic_attachments=lambda *args, **kwargs: [attachment])
        backend.network = S(get_network_security_group=lambda _: S(data=nsg), get_vnic=lambda _: S(data=vnic), get_subnet=lambda _: S(data=subnet))
        backend.all_pages = lambda method, *args, **kwargs: method(*args, **kwargs)
        backend.verify()
        for obj, field, invalid in [(instance,'lifecycle_state','STOPPED'),(instance,'shape','paid-shape'),
                                    (instance,'region','different'),(instance,'display_name','different'),
                                    (vnic,'public_ip','1.1.1.1'),(vnic,'nsg_ids',[]),(subnet,'vcn_id','other-vcn')]:
            original = getattr(obj, field)
            setattr(obj, field, invalid)
            with self.assertRaises(runner.RunnerError):
                backend.verify()
            setattr(obj, field, original)


if __name__ == '__main__':
    unittest.main()
