import React from 'react';
import { Text, View } from 'react-native';
import { c, s } from '../theme';
import { openSource } from './ui';

function inline(text: string): React.ReactNode[] {
  const pieces = text.split(/(\*\*[^*]+\*\*|\[[^\]]+\]\(https:\/\/[^\s)]+\)|`[^`]+`|\*[^*\n]+\*)/g);
  return pieces.map((piece,index)=>{
    if(piece.startsWith('**')&&piece.endsWith('**')) return <Text key={index} style={{fontWeight:'700'}}>{piece.slice(2,-2)}</Text>;
    const link=piece.match(/^\[([^\]]+)\]\((https:\/\/[^\s)]+)\)$/);
    if(link) return <Text key={index} accessibilityRole="link" onPress={()=>openSource(link[2])} style={{color:c.teal,textDecorationLine:'underline'}}>{link[1]}</Text>;
    if(piece.startsWith('`')&&piece.endsWith('`')) return <Text key={index} style={{fontFamily:'monospace',fontSize:13,backgroundColor:c.pale}}>{piece.slice(1,-1)}</Text>;
    if(piece.startsWith('*')&&piece.endsWith('*')) return <Text key={index} style={{fontStyle:'italic'}}>{piece.slice(1,-1)}</Text>;
    return piece;
  });
}

/** A small native renderer: readable Markdown without executing HTML or embedded content. */
export function MarkdownText({content}:{content:string}) {
  const lines=content.replace(/\r\n/g,'\n').split('\n');let inCode=false;
  return <View style={{gap:8}}>{lines.map((line,index)=>{
    if(line.trim().startsWith('```')){inCode=!inCode;return null;}
    if(!line.trim())return <View key={index} style={{height:3}}/>;
    if(inCode)return <Text key={index} selectable style={[s.body,{fontFamily:'monospace',fontSize:12,backgroundColor:'#F3F5EE',padding:9}]}>{line}</Text>;
    if(/^\s*([-*_])(?:\s*\1){2,}\s*$/.test(line))return <View key={index} style={s.divider}/>;
    const heading=line.match(/^#{1,4}\s+(.+)$/);
    if(heading)return <Text key={index} selectable style={{fontSize:17,fontWeight:'700',lineHeight:25,color:c.ink,marginTop:index?7:0}}>{inline(heading[1])}</Text>;
    const item=line.match(/^\s*(?:([-*•])|(\d+)[.)])\s+(.+)$/);
    if(item)return <View key={index} style={{flexDirection:'row',gap:9,paddingLeft:4}}><Text style={[s.body,{width:item[2]?23:12,color:c.teal}]}>{item[2]?`${item[2]}.`:'•'}</Text><Text selectable style={[s.body,{flex:1,lineHeight:25}]}>{inline(item[3])}</Text></View>;
    if(line.startsWith('> '))return <View key={index} style={{borderLeftWidth:3,borderColor:'#B5CBB1',paddingLeft:12}}><Text selectable style={[s.body,{color:c.muted}]}>{inline(line.slice(2))}</Text></View>;
    if(/^\s*\|(?:[-:\s]+\|)+\s*$/.test(line))return null;
    const readable=line.startsWith('|')?line.replace(/^\||\|$/g,'').split('|').map(value=>value.trim()).join('  ·  '):line;
    return <Text key={index} selectable style={[s.body,{lineHeight:25}]}>{inline(readable)}</Text>;
  })}</View>;
}

export function speechText(content:string){return content.replace(/\[([^\]]+)\]\([^\)]+\)/g,'$1').replace(/[#*`>|]/g,'').replace(/\n{2,}/g,'. ');}
