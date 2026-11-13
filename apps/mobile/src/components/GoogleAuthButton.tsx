import React from 'react';
import {Image,Pressable} from 'react-native';

/** Unmodified pre-approved Google asset; preserve its aspect ratio and colors. */
export function GoogleAuthButton({disabled,onPress}:{disabled:boolean;onPress:()=>void}){
  return <Pressable accessibilityRole="button" accessibilityLabel="Sign in with Google" disabled={disabled} onPress={onPress} style={({pressed})=>({minHeight:48,alignItems:'center',justifyContent:'center',opacity:disabled?.45:pressed?.75:1})}><Image accessible={false} source={require('../../assets/google-sign-in.png')} resizeMode="contain" style={{width:212.4,height:48,maxWidth:'100%'}}/></Pressable>;
}
