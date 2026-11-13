import React, { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';
import type { Side } from '@reeknee/contracts';
import { useStore } from '../state';
import { c, s, serif } from '../theme';
import { Button, Choices, Field, Icon } from './ui';
import {PolicyLinks} from './PolicyLinks';
import { QueueSheet } from './sheets';
import {isTimezone} from '../timezone';

export function AccountOnboarding() {
  const { snapshot, run, syncing, error, reset, queue } = useStore();
  const profile = snapshot!.profile;
  const [name, setName] = useState(profile.name);
  const [side, setSide] = useState<Side>(profile.side);
  // Existing/imported preferences are authoritative; do not replace them with a new device's zone.
  const [timezone,setTimezone]=useState(snapshot!.preferences.timezone);
  const [notice, setNotice] = useState('');const [review,setReview]=useState(false);
  const save = async () => {
    setNotice('');
    try { await run({ type: 'profile.update', payload: { name: name.trim(), side, procedure: profile.procedure, surgeryDate: profile.surgeryDate, graftType: profile.graftType, restrictions: profile.restrictions, onboardingCompleted: true,onboardingTimezone:timezone.trim() } }); }
    catch (e) { setNotice(e instanceof Error ? e.message : 'Could not save your profile. Please try again.'); }
  };
  return <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', padding: 24, backgroundColor: c.bg }}><View style={{ maxWidth: 520, width: '100%', alignSelf: 'center', gap: 20 }}>
    <Icon name="leaf-outline" size={38} color={c.teal}/>
    <Text style={s.label}>YOUR SPACE, FROM THE START</Text>
    <Text accessibilityRole="header" style={{ fontFamily: serif, fontSize: 34, color: c.ink }}>Let’s get to know you.</Text>
    <Text style={s.muted}>Share only what you want to. You can add or change your recovery details in My Recovery later.</Text>
    <Field label="What should we call you? (optional)" value={name} onChange={setName} placeholder="Your name or a nickname"/>
    <Text style={s.muted}>Which knee are you recovering with?</Text>
    <Choices value={side} options={[{ value: 'left', label: 'Left knee' }, { value: 'right', label: 'Right knee' }, { value: 'unspecified', label: 'Skip for now' }]} onChange={setSide}/>
    <Field label="Your time zone" value={timezone} onChange={setTimezone} placeholder="e.g. Asia/Kolkata"/>
    <Text style={s.muted}>Reminders and daily progress use this time zone. Check it before continuing; you can change it later in Preferences.</Text>
    {!isTimezone(timezone)&&<Text accessibilityRole="alert" style={{color:c.red}}>Enter a valid time zone, such as Asia/Kolkata or America/New_York.</Text>}
    <Text style={{ fontSize: 12, lineHeight: 20, color: c.muted }}>ReeKnee helps you keep track and learn. It does not replace your care team’s advice or prescribe your rehabilitation.</Text>
    {(notice || error) && <Text accessibilityRole="alert" style={{ color: c.red, lineHeight: 20 }}>{notice || error}</Text>}
    <Button label={syncing ? 'Saving your space…' : 'Make this my space'} disabled={syncing || queue.length > 0||!isTimezone(timezone)} onPress={() => void save()}/>
    {queue.length>0&&<Button label="Review pending profile change" variant="soft" onPress={()=>setReview(true)}/>}
    {review&&<QueueSheet onClose={()=>setReview(false)}/>}
    <PolicyLinks/>
    <Button label="Sign out" variant="ghost" disabled={syncing || queue.length > 0} onPress={() => void reset().catch(e => setNotice(e.message))}/>
  </View></ScrollView>;
}
