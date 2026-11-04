// Shell translations (English source, Hindi, Marathi). A missing key falls back to English, then to the key itself.
// The language is the account preference (/me/preferences); a choice made in the header is saved there and remembered on this device.
const KEY = 'agro360.lang';
export const LANGS = [
  ['en', 'English'],
  ['hi', 'हिन्दी'],
  ['mr', 'मराठी'],
];
const T = {
  hi: {
    Home: 'होम',
    'My account': 'मेरा खाता',
    Users: 'उपयोगकर्ता',
    'Roles & permissions': 'भूमिकाएँ और अनुमतियाँ',
    'Security centre': 'सुरक्षा केंद्र',
    Products: 'उत्पाद',
    Inventory: 'स्टॉक',
    Purchases: 'खरीद',
    Sales: 'बिक्री',
    Settings: 'सेटिंग्स',
    General: 'सामान्य',
    Administration: 'प्रशासन',
    Operations: 'संचालन',
    Setup: 'सेटअप',
    'Audit trail': 'ऑडिट ट्रेल',
    Documents: 'दस्तावेज़',
    Configuration: 'कॉन्फ़िगरेशन',
    'Import history': 'इम्पोर्ट इतिहास',
    Platform: 'प्लेटफ़ॉर्म',
    'Search screens...': 'स्क्रीन खोजें...',
    'Sign out': 'साइन आउट',
    'Access denied': 'पहुँच अस्वीकृत',
    'Back to home': 'होम पर वापस',
    Loading: 'लोड हो रहा है...',
  },
  mr: {
    Home: 'होम',
    'My account': 'माझे खाते',
    Users: 'वापरकर्ते',
    'Roles & permissions': 'भूमिका आणि परवानग्या',
    'Security centre': 'सुरक्षा केंद्र',
    Products: 'उत्पादने',
    Inventory: 'साठा',
    Purchases: 'खरेदी',
    Sales: 'विक्री',
    Settings: 'सेटिंग्ज',
    General: 'सामान्य',
    Administration: 'प्रशासन',
    Operations: 'कार्यवाही',
    Setup: 'सेटअप',
    'Audit trail': 'ऑडिट ट्रेल',
    Documents: 'कागदपत्रे',
    Configuration: 'कॉन्फिगरेशन',
    'Import history': 'इम्पोर्ट इतिहास',
    Platform: 'प्लॅटफॉर्म',
    'Search screens...': 'स्क्रीन शोधा...',
    'Sign out': 'साइन आउट',
    'Access denied': 'प्रवेश नाकारला',
    'Back to home': 'मुख्यपृष्ठावर परत',
    Loading: 'लोड होत आहे...',
  },
};
let lang = 'en';
export const getLang = () => lang;
export const storedLang = () => {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
};
export function setLang(l) {
  lang = LANGS.some(([v]) => v === l) ? l : 'en';
  document.documentElement.lang = lang;
  try {
    localStorage.setItem(KEY, lang);
  } catch {
    /* not remembered */
  }
}
export const t = (s) => T[lang]?.[s] ?? s;
