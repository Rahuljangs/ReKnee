import { Platform, StyleSheet } from 'react-native';
export const c = { bg:'#F7F8F2', paper:'#FFFFFF', ink:'#253E37', muted:'#738078', teal:'#276B58', dark:'#194E3F', pale:'#E8F0E8', lime:'#DCE9B6', line:'#E3E7DE', sand:'#F1E8D8', warm:'#A5663D', red:'#A5473D', blue:'#E8EEF1' };
export const serif = Platform.select({ web:'Georgia, serif', ios:'Georgia', default:'serif' });
export const s = StyleSheet.create({
  row:{flexDirection:'row',alignItems:'center',gap:10}, between:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:12}, stack:{gap:16},
  card:{backgroundColor:c.paper,borderWidth:1,borderColor:c.line,borderRadius:22,padding:24},
  title:{fontSize:26,fontFamily:serif,color:c.ink,lineHeight:34}, h2:{fontSize:20,color:c.ink,fontWeight:'600',lineHeight:28},
  body:{fontSize:15,lineHeight:23,color:c.ink}, muted:{fontSize:13,lineHeight:20,color:c.muted}, label:{fontSize:11,fontWeight:'700',letterSpacing:1.8,color:c.muted},
  input:{minHeight:48,borderWidth:1,borderColor:c.line,borderRadius:12,backgroundColor:'#FAFBF8',paddingHorizontal:14,paddingVertical:12,fontSize:15,lineHeight:22,color:c.ink},
  divider:{height:1,backgroundColor:c.line,marginVertical:8},
});
