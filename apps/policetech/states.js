// Postal code, Census (FIPS) number and name of each state and territory, for
// the app and for tools/build-policetech.mjs
export const STATES = [
  ['AL', '01', 'Alabama'], ['AK', '02', 'Alaska'], ['AZ', '04', 'Arizona'], ['AR', '05', 'Arkansas'], ['CA', '06', 'California'], ['CO', '08', 'Colorado'],
  ['CT', '09', 'Connecticut'], ['DE', '10', 'Delaware'], ['DC', '11', 'District of Columbia'], ['FL', '12', 'Florida'], ['GA', '13', 'Georgia'], ['HI', '15', 'Hawaii'],
  ['ID', '16', 'Idaho'], ['IL', '17', 'Illinois'], ['IN', '18', 'Indiana'], ['IA', '19', 'Iowa'], ['KS', '20', 'Kansas'], ['KY', '21', 'Kentucky'],
  ['LA', '22', 'Louisiana'], ['ME', '23', 'Maine'], ['MD', '24', 'Maryland'], ['MA', '25', 'Massachusetts'], ['MI', '26', 'Michigan'], ['MN', '27', 'Minnesota'],
  ['MS', '28', 'Mississippi'], ['MO', '29', 'Missouri'], ['MT', '30', 'Montana'], ['NE', '31', 'Nebraska'], ['NV', '32', 'Nevada'], ['NH', '33', 'New Hampshire'],
  ['NJ', '34', 'New Jersey'], ['NM', '35', 'New Mexico'], ['NY', '36', 'New York'], ['NC', '37', 'North Carolina'], ['ND', '38', 'North Dakota'], ['OH', '39', 'Ohio'],
  ['OK', '40', 'Oklahoma'], ['OR', '41', 'Oregon'], ['PA', '42', 'Pennsylvania'], ['RI', '44', 'Rhode Island'], ['SC', '45', 'South Carolina'], ['SD', '46', 'South Dakota'],
  ['TN', '47', 'Tennessee'], ['TX', '48', 'Texas'], ['UT', '49', 'Utah'], ['VT', '50', 'Vermont'], ['VA', '51', 'Virginia'], ['WA', '53', 'Washington'],
  ['WV', '54', 'West Virginia'], ['WI', '55', 'Wisconsin'], ['WY', '56', 'Wyoming'],
  ['GU', '66', 'Guam'], ['PR', '72', 'Puerto Rico'], ['VI', '78', 'US Virgin Islands'],
];
const byFips = new Map(STATES.map(([code, fips, name]) => [fips, { code, name }]));

// The state a county's five-digit Census number belongs to
export const stateOf = county => byFips.get(county.slice(0, 2)) || { code: '', name: '' };

// "Cook" -> "Cook County". Louisiana has parishes, Alaska boroughs, and some
// cities (numbered from 510, as St. Louis is) belong to no county.
const CITY_IN_NAME = ['51036', '51095'];   // Charles City and James City, Virginia, are counties all the same
export function countyName(county, name) {
  const { code } = stateOf(county);
  if (code === 'LA') return `${name} Parish`;
  if (['AK', 'DC', 'GU', 'PR', 'VI'].includes(code) || (+county.slice(2) >= 510 && ['MD', 'MO', 'NV', 'VA'].includes(code)) || (/ City$/.test(name) && !CITY_IN_NAME.includes(county))) return name;
  if (/ County$/.test(name)) return name;   // the Census writes Honolulu's as "Honolulu City and County"
  return `${name} County`;
}
