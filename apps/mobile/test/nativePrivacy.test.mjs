import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from '../plugins/withPrivateStorage.cjs';
import appConfigModule from '../app.config.ts';
const appConfig=appConfigModule.default??appConfigModule;
const swift=`internal import Expo\nimport React\n@main\nclass AppDelegate: ExpoAppDelegate {\n public override func application(\n _ application: UIApplication,\n didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil\n ) -> Bool {\n let delegate = ReactNativeDelegate()\n return super.application(application, didFinishLaunchingWithOptions: launchOptions)\n }\n}\n`;
test('Swift backup exclusion runs before React startup, affects only SQLite, and survives repeat prebuild',()=>{
 const result=plugin.protectAppDelegate(swift);
 assert.ok(result.indexOf('isExcludedFromBackup = true')<result.indexOf('let delegate = ReactNativeDelegate()'));
 assert.match(result,/appendingPathComponent\("SQLite", isDirectory: true\)/);
 assert.doesNotMatch(result,/removeItem|deleteFile|removeDirectory/);
 assert.equal(plugin.protectAppDelegate(result),result);
});
test('an unsupported native launch template fails at build time rather than silently losing backup protection',()=>{
 assert.throws(()=>plugin.protectAppDelegate('import Foundation\nclass ChangedDelegate {}'),/launch hook/);
});
test('all private Android domains are excluded from legacy, cloud and device-transfer backups',()=>{
 const domains=['root','file','database','sharedpref','external','device_root','device_file','device_database','device_sharedpref'];
 const sections=[plugin.backupRules,...['cloud-backup','device-transfer'].map(tag=>plugin.extractionRules.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`))[1])];
 for(const xml of sections){assert.doesNotMatch(xml,/<include\b/);assert.deepEqual([...xml.matchAll(/<exclude domain="([^"]+)" path="\."\/>/g)].map(match=>match[1]).sort(),domains.slice().sort());}
});
test('local notifications do not request APNs and disabled Apple login has no entitlement',()=>{
 const base={'aps-environment':'development','com.apple.developer.applesignin':['Default'],'other-capability':true};
 assert.deepEqual(plugin.removeUnusedCapabilities({...base},false),{'other-capability':true});
 assert.deepEqual(plugin.removeUnusedCapabilities({...base},true),{'com.apple.developer.applesignin':['Default'],'other-capability':true});
});
test('Android disables bundled remote registration while retaining unrelated notification metadata',()=>{
 const app={$:{'android:name':'.MainApplication'},'meta-data':[
  {$:{'android:name':'firebase_messaging_auto_init_enabled','android:value':'true'}},
  {$:{'android:name':'com.google.firebase.messaging.default_notification_channel_id','android:value':'saved-reminders'}},
 ]};
 const result=plugin.disableUnusedRemoteMessaging(app);
 const values=Object.fromEntries(result['meta-data'].map(item=>[item.$['android:name'],item.$['android:value']]));
 assert.equal(values.firebase_messaging_auto_init_enabled,'false');
 assert.equal(values.firebase_analytics_collection_enabled,'false');
 assert.equal(values['com.google.firebase.messaging.default_notification_channel_id'],'saved-reminders');
 const first=structuredClone(result);
 assert.deepEqual(plugin.disableUnusedRemoteMessaging(result),first);
});
test('release permission policy excludes unused capabilities without disabling local reminders or dictation',()=>{
 const config=appConfig({config:{name:'ReeKnee',slug:'reeknee'}});
 const blocked=new Set(config.android.blockedPermissions);
 for(const permission of ['SYSTEM_ALERT_WINDOW','READ_EXTERNAL_STORAGE','WRITE_EXTERNAL_STORAGE','USE_BIOMETRIC','USE_FINGERPRINT','SCHEDULE_EXACT_ALARM','USE_EXACT_ALARM'])assert.ok(blocked.has(`android.permission.${permission}`),permission);
 assert.ok(blocked.has('com.google.android.c2dm.permission.RECEIVE'));
 for(const permission of ['RECEIVE_BOOT_COMPLETED','POST_NOTIFICATIONS','VIBRATE','INTERNET','ACCESS_NETWORK_STATE','WAKE_LOCK','RECORD_AUDIO'])assert.ok(!blocked.has(`android.permission.${permission}`),permission);
});
