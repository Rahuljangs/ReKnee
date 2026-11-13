import 'firebase/auth';
// Firebase's top-level types omit this React Native export. Metro resolves its
// official react-native implementation; the signature matches the shipped RN d.ts.
declare module 'firebase/auth' {
  export function getReactNativePersistence(storage: import('firebase/auth').ReactNativeAsyncStorage): import('firebase/auth').Persistence;
}
