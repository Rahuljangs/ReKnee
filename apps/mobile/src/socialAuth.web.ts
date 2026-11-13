import {GoogleAuthProvider,signInWithPopup} from 'firebase/auth';
import {firebaseAuth} from './firebaseClient';
export const googleEnabled=true;
export const appleSignInEnabled=false;
export async function signInGoogle(){const provider=new GoogleAuthProvider();provider.setCustomParameters({prompt:'select_account'});await signInWithPopup(firebaseAuth(),provider);}
export async function signInApple(){throw new Error('Apple sign-in is not enabled on this website.');}
