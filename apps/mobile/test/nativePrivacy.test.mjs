import test from 'node:test';
import assert from 'node:assert/strict';
import plugin from '../plugins/withPrivateStorage.cjs';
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
