import type {ConfigContext,ExpoConfig} from 'expo/config';

export default ({config}:ConfigContext):ExpoConfig=>{
  if(process.env.EAS_BUILD==='true'&&process.env.EXPO_PUBLIC_AUTH_MODE==='firebase'){
    const required=['EXPO_PUBLIC_FIREBASE_API_KEY','EXPO_PUBLIC_FIREBASE_AUTH_DOMAIN','EXPO_PUBLIC_FIREBASE_PROJECT_ID','EXPO_PUBLIC_FIREBASE_APP_ID','EXPO_PUBLIC_API_URL'];
    if(required.some(key=>!process.env[key]))throw new Error('This Firebase build is missing public configuration. Set the Firebase client config and API URL in the selected EAS environment.');
    if(!process.env.EXPO_PUBLIC_API_URL?.startsWith('https://'))throw new Error('Release builds require an HTTPS API URL.');
  }
  const apple=process.env.EXPO_PUBLIC_APPLE_SIGN_IN_ENABLED==='true';
  const googleIosScheme=process.env.EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME;
  const plugins:NonNullable<ExpoConfig['plugins']>=[...(config.plugins??[])];
  // Android needs autolinking and a registered signing SHA; its ID token audience is
  // configured in socialAuth. We use Firebase JS, not the native Firebase SDK.
  if(apple&&googleIosScheme)plugins.push(['@react-native-google-signin/google-signin',{iosUrlScheme:googleIosScheme}]);
  if(apple)plugins.push('expo-apple-authentication');
  plugins.push(['expo-notifications',{icon:'./assets/notification.png',color:'#205E51',defaultChannel:'saved-reminders',enableRemoteNotifications:false,enableBackgroundRemoteNotifications:false}]);
  plugins.push(['expo-splash-screen',{backgroundColor:'#F7F8F2',image:'./assets/splash.png',imageWidth:160}]);
  plugins.push(['./plugins/withPrivateStorage.cjs',{appleEnabled:apple}]);
  const projectId=process.env.EXPO_PUBLIC_EAS_PROJECT_ID||'2617601f-0480-47e0-81ed-ba551eef40e9';
  return {...config,name:'ReeKnee',slug:'reeknee',owner:'reeknee-app',icon:'./assets/icon.png',plugins,
    ios:{...config.ios,usesAppleSignIn:apple},
    android:{...config.android,adaptiveIcon:{backgroundColor:'#205E51',foregroundImage:'./assets/adaptive-icon.png',monochromeImage:'./assets/notification.png'},blockedPermissions:[
      'android.permission.SCHEDULE_EXACT_ALARM','android.permission.USE_EXACT_ALARM',
      // Bundled modules declare these, but ReeKnee has no overlays, shared media,
      // biometric unlock or remote push registration. Local reminders remain enabled.
      'android.permission.SYSTEM_ALERT_WINDOW',
      'android.permission.READ_EXTERNAL_STORAGE','android.permission.WRITE_EXTERNAL_STORAGE',
      'android.permission.USE_BIOMETRIC','android.permission.USE_FINGERPRINT',
      'com.google.android.c2dm.permission.RECEIVE',
    ]},
    web:{...config.web,favicon:'./assets/favicon.png'},
    extra:{...config.extra,previewOnly:true,...(projectId?{eas:{projectId}}:{})},
  };
};
