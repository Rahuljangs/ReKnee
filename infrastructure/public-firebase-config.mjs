// The browser needs Firebase's public client settings, never Admin credentials.
const fields = ['apiKey', 'authDomain', 'projectId', 'storageBucket', 'messagingSenderId', 'appId'];
const placeholder = '  firebase: null, // @deployment-firebase-public-config';

export function validatePublicFirebaseConfig(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Object.keys(input).some(key => !fields.includes(key))
    || fields.some(key => typeof input[key] !== 'string' || !input[key] || input[key].length > 200)) {
    throw new Error('Expected only the six public Firebase web-app configuration fields.');
  }
  if (input.projectId !== 'reeknee' || input.authDomain !== 'reeknee.firebaseapp.com'
    || input.storageBucket !== 'reeknee.firebasestorage.app') {
    throw new Error('Public Firebase configuration must target the ReeKnee project.');
  }
  if (!/^[A-Za-z0-9_-]+$/.test(input.apiKey) || !/^\d+$/.test(input.messagingSenderId)
    || !/^1:\d+:web:[a-f0-9]+$/.test(input.appId)
    || input.appId.split(':')[1] !== input.messagingSenderId) {
    throw new Error('Invalid public Firebase browser app configuration.');
  }
  return Object.fromEntries(fields.map(key => [key, input[key]]));
}

export function renderPublicFirebaseConfig(template, input) {
  if (typeof template !== 'string' || template.split(placeholder).length !== 2
    || template.split('\n').filter(line => line === placeholder).length !== 1
    || [...template.matchAll(/\bfirebase\s*:/g)].length !== 1) {
    throw new Error('Public config must contain exactly one Firebase deployment placeholder.');
  }
  const config = validatePublicFirebaseConfig(input);
  return template.replace(placeholder, `  firebase: ${JSON.stringify(config, null, 2)},`);
}
