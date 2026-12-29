// Shared constants and price helpers. No DOM, no storage.
// Globals: DAY, CONDITIONS, LANGUAGES, FINISHES, euro, priceOf, today, plural
'use strict';
const DAY = 86400000;
const CONDITIONS = { mint: 'Mint', near_mint: 'Near Mint', excellent: 'Excellent', good: 'Good', light_played: 'Light Played', played: 'Played', poor: 'Poor' };
const LANGUAGES = { en: 'English', de: 'German', fr: 'French', it: 'Italian', es: 'Spanish', pt: 'Portuguese', ja: 'Japanese', ko: 'Korean', ru: 'Russian', zhs: 'Chinese (S)', zht: 'Chinese (T)' };
const FINISHES = { nonfoil: 'Normal', foil: 'Foil', etched: 'Etched' };

const euro = (v) => (v == null ? '—' : v.toLocaleString('de-DE', { style: 'currency', currency: 'EUR' }));
// Scryfall has no euro price for etched cards.
const priceOf = (record, finish) => (!record || finish === 'etched' ? null : finish === 'foil' ? record.eurFoil : record.eur);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
// Local date as YYYY-MM-DD (toISOString would give yesterday shortly after midnight).
const today = () => new Date().toLocaleDateString('sv-SE');
