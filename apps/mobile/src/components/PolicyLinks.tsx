import React from 'react';
import {View} from 'react-native';
import {Button,openSource} from './ui';
export function PolicyLinks(){return <View style={{flexDirection:'row',flexWrap:'wrap',gap:4}}><Button small variant="ghost" label="Privacy" onPress={()=>openSource('https://reeknee.web.app/privacy.html')}/><Button small variant="ghost" label="Support" onPress={()=>openSource('https://reeknee.web.app/support.html')}/><Button small variant="ghost" label="Account deletion" onPress={()=>openSource('https://reeknee.web.app/delete-account.html')}/></View>;}
