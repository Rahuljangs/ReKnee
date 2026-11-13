const fs = require('node:fs/promises');
const path = require('node:path');
const {AndroidConfig,withAndroidManifest,withDangerousMod,withAppDelegate,withEntitlementsPlist,withInfoPlist} = require('expo/config-plugins');

const domains=['root','file','database','sharedpref','external','device_root','device_file','device_database','device_sharedpref'];
const exclusions=domains.map(domain=>`    <exclude domain="${domain}" path="."/>`).join('\n');
const backupRules=`<?xml version="1.0" encoding="utf-8"?>\n<full-backup-content>\n${exclusions}\n</full-backup-content>\n`;
const extractionRules=`<?xml version="1.0" encoding="utf-8"?>\n<data-extraction-rules>\n  <cloud-backup>\n${exclusions}\n  </cloud-backup>\n  <device-transfer>\n${exclusions}\n  </device-transfer>\n</data-extraction-rules>\n`;
const protection=`
    // @generated begin reeknee-private-storage
    // Create only Expo SQLite's directory, before React can open the encrypted cache.
    do {
      guard let documents = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else {
        fatalError("ReeKnee could not protect local storage.")
      }
      var databaseDirectory = documents.appendingPathComponent("SQLite", isDirectory: true)
      try FileManager.default.createDirectory(at: databaseDirectory, withIntermediateDirectories: true)
      var resourceValues = URLResourceValues()
      resourceValues.isExcludedFromBackup = true
      try databaseDirectory.setResourceValues(resourceValues)
    } catch {
      // Do not start React/database writes if the privacy boundary cannot be applied.
      fatalError("ReeKnee could not protect local storage.")
    }
    // @generated end reeknee-private-storage
`;
function protectAppDelegate(contents){
  let result=contents.replace(/\n\s*\/\/ @generated begin reeknee-private-storage[\s\S]*?\/\/ @generated end reeknee-private-storage\n/g,'');
  if(!/^(?:internal )?import Foundation$/m.test(result))result=`import Foundation\n${result}`;
  const lifecycle=/(didFinishLaunchingWithOptions[\s\S]*?\)\s*->\s*Bool\s*\{)/;
  if(!lifecycle.test(result))throw new Error('ReeKnee backup protection requires the Expo Swift application launch hook.');
  return result.replace(lifecycle,`$1${protection}`);
}
function removeUnusedCapabilities(entitlements,appleEnabled){
  delete entitlements['aps-environment'];
  if(!appleEnabled)delete entitlements['com.apple.developer.applesignin'];
  return entitlements;
}
function disableUnusedRemoteMessaging(app){
  // Expo bundles FCM on Android even when only local notifications are used.
  // Firebase documents both flags as necessary to prevent automatic registration.
  for(const name of ['firebase_messaging_auto_init_enabled','firebase_analytics_collection_enabled']){
    AndroidConfig.Manifest.addMetaDataItemToMainApplication(app,name,'false');
  }
  return app;
}
function withPrivateStorage(config,{appleEnabled=false}={}){
  config=withAndroidManifest(config,config=>{
    const app=AndroidConfig.Manifest.getMainApplicationOrThrow(config.modResults);
    app.$['android:allowBackup']='false';
    app.$['android:fullBackupContent']='@xml/reeknee_backup_rules';
    app.$['android:dataExtractionRules']='@xml/reeknee_data_extraction_rules';
    disableUnusedRemoteMessaging(app);
    return config;
  });
  config=withDangerousMod(config,['android',async config=>{
    const directory=path.join(config.modRequest.platformProjectRoot,'app/src/main/res/xml');
    await fs.mkdir(directory,{recursive:true});
    await fs.writeFile(path.join(directory,'reeknee_backup_rules.xml'),backupRules);
    await fs.writeFile(path.join(directory,'reeknee_data_extraction_rules.xml'),extractionRules);
    return config;
  }]);
  config=withAppDelegate(config,config=>{
    if(config.modResults.language!=='swift')throw new Error('ReeKnee private storage requires the Expo Swift AppDelegate.');
    config.modResults.contents=protectAppDelegate(config.modResults.contents);
    return config;
  });
  config=withEntitlementsPlist(config,config=>{config.modResults=removeUnusedCapabilities(config.modResults,appleEnabled);return config;});
  config=withInfoPlist(config,config=>{delete config.modResults.NSFaceIDUsageDescription;return config;});
  return config;
}
module.exports=withPrivateStorage;
module.exports.protectAppDelegate=protectAppDelegate;
module.exports.removeUnusedCapabilities=removeUnusedCapabilities;
module.exports.disableUnusedRemoteMessaging=disableUnusedRemoteMessaging;
module.exports.backupRules=backupRules;
module.exports.extractionRules=extractionRules;
