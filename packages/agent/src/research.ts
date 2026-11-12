/** The automatic search projects an allowlist of topic terms, never a transcript,
 * name, date, quantity, account ID or contact detail. More specific topics can be
 * requested through the typed research tool with a general query only.
 */
export function researchTopic(text:string):string|null{
  const clinicalQuestion=/\b(?:research|evidence|safe|is it true|does it help|will it help|if)\b/i.test(text)||/\?/.test(text)&&/\b(?:heal|benefit|help|work|good)\b/i.test(text);
  if(!clinicalQuestion&&(/\b(?:i choose|i want to track|my own|personal (?:food|plan|routine)|as food anyway)\b/i.test(text)||/\b(?:can|could|will|would) you (?:please )?(?:remind|create|log|update|change|pause)\b/i.test(text)||/\bhow (?:do i|can i|to) (?:log|track|bookmark|edit|change)\b/i.test(text)))return null;
  if(!/\b(?:what|why|how|can|does|do|is|are|should|evidence|research|study|studies|true|help|benefit|explain|learn|teach|safe|quality|strengthen|reddit)\b/i.test(text))return null;
  if(/\b(?:muskmell?on|musk\s*melon|cantaloupe|melon seed|cucumis)\b/i.test(text))return '(muskmelon OR "Cucumis melo" OR cantaloupe) AND seed AND (ligament OR tendon OR collagen)';
  if(/\bapples?\b/i.test(text))return `(apple OR "Malus domestica")${/\bseeds?\b/i.test(text)?' AND seed':''} AND (ligament OR tendon OR recovery)`;
  const foods=['protein','collagen','creatine','vitamin','supplement','calcium','turmeric','curcumin','nutrition','food','seed','nuts','yogurt','diet','fruit','vegetable','banana','orange','milk','egg','fish','chicken','almond','walnut','pumpkin','sesame','flax','chia','honey','ginger','zinc','magnesium'];
  const found=foods.filter(term=>new RegExp(`\\b${term}s?\\b`,'i').test(text));
  if(found.length)return `(${found.join(' OR ')}) AND (recovery OR ligament OR tendon)`;
  if(/\b(?:acl|graft|ligament|knee|rehab|rehabilitation|swelling|pain|exercise)\b/i.test(text)){
    const themes=['graft','healing','pain','swelling','exercise','rehabilitation','mechanism','strength'];
    const selected=themes.filter(term=>new RegExp(`\\b${term}\\b`,'i').test(text));
    return `"anterior cruciate ligament" AND (${selected.length?selected.join(' OR '):'rehabilitation'})`;
  }
  return null;
}
