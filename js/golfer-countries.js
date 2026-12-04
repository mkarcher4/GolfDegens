// Golfer nationality for the Stats tab's country filter, checked against PGA Tour / ESPN player pages.
// Golfers drafted in the app later fall back to the country ESPN sends with each pick.
// England, Scotland, Wales and Northern Ireland are listed separately, as golf does.

// code → [display name, flag-icons code]
export const COUNTRIES = {
  USA: ['United States', 'us'], ENG: ['England', 'gb-eng'], SCO: ['Scotland', 'gb-sct'], NIR: ['Northern Ireland', 'gb-nir'],
  WAL: ['Wales', 'gb-wls'], IRL: ['Ireland', 'ie'], CAN: ['Canada', 'ca'], AUS: ['Australia', 'au'], NZL: ['New Zealand', 'nz'],
  RSA: ['South Africa', 'za'], KOR: ['South Korea', 'kr'], JPN: ['Japan', 'jp'], CHN: ['China', 'cn'], TPE: ['Chinese Taipei', 'tw'],
  PHI: ['Philippines', 'ph'], IND: ['India', 'in'], SWE: ['Sweden', 'se'], NOR: ['Norway', 'no'], DEN: ['Denmark', 'dk'],
  FIN: ['Finland', 'fi'], GER: ['Germany', 'de'], AUT: ['Austria', 'at'], BEL: ['Belgium', 'be'], FRA: ['France', 'fr'],
  ESP: ['Spain', 'es'], ITA: ['Italy', 'it'], POL: ['Poland', 'pl'], ARG: ['Argentina', 'ar'], CHI: ['Chile', 'cl'],
  COL: ['Colombia', 'co'], VEN: ['Venezuela', 've'], MEX: ['Mexico', 'mx'],
};

const BY_COUNTRY = {
  ENG: ['Tommy Fleetwood', 'Matt Fitzpatrick', 'Alex Fitzpatrick', 'Justin Rose', 'Tyrrell Hatton', 'Aaron Rai', 'Harry Hall',
    'Matt Wallace', 'Laurie Canter', 'Jordan Smith', 'Marco Penge', 'Dan Brown', 'Daniel Brown'],
  SCO: ['Robert MacIntyre', 'Russell Knox'],
  NIR: ['Rory McIlroy', 'Tom McKibbin'],
  IRL: ['Shane Lowry', 'Séamus Power'],
  CAN: ['Corey Conners', 'Nick Taylor', 'Taylor Pendrith', 'Mackenzie Hughes', 'Adam Hadwin', 'Adam Svensson', 'Sudarshan Yellamaraju', 'Ben Silverman'],
  AUS: ['Jason Day', 'Adam Scott', 'Min Woo Lee', 'Cam Davis', 'Cameron Smith', 'Karl Vilips'],
  NZL: ['Ryan Fox'],
  RSA: ['Christiaan Bezuidenhout', 'Erik van Rooyen', 'Garrick Higgo', 'Dean Burmester', 'Aldrich Potgieter', 'Thriston Lawrence',
    'Louis Oosthuizen', 'Casey Jarvis'],
  KOR: ['Si Woo Kim', 'Sungjae Im', 'Tom Kim', 'Byeong Hun An', 'K.H. Lee'],
  JPN: ['Hideki Matsuyama', 'Ryo Hisatsune', 'Takumi Kanaya'],
  CHN: ['Haotong Li', 'Carl Yuan'],
  TPE: ['Kevin Yu', 'C.T. Pan'],
  PHI: ['Rico Hoey'],
  IND: ['Shubhankar Sharma'],
  SWE: ['Ludvig Åberg', 'Alex Noren', 'Jesper Svensson', 'Henrik Norlander'],
  NOR: ['Viktor Hovland', 'Kristoffer Reitan'],
  DEN: ['Nicolai Højgaard', 'Rasmus Højgaard', 'Thorbjørn Olesen', 'Niklas Nørgaard', 'Rasmus Neergaard-Petersen'],
  FIN: ['Sami Välimäki'],
  GER: ['Stephan Jaeger', 'Matti Schmid'],
  AUT: ['Sepp Straka'],
  BEL: ['Thomas Detry', 'Adrien Dumont De Chassart'],
  FRA: ['Matthieu Pavon', 'Victor Perez', 'Antoine Rozner'],
  ESP: ['Jon Rahm', 'Sergio Garcia', 'David Puig', 'Eugenio Chacarra'],
  ITA: ['Matteo Manassero'],
  POL: ['Adrian Meronk'],
  ARG: ['Emiliano Grillo', 'Alejandro Tosti'],
  CHI: ['Joaquín Niemann'],
  COL: ['Nico Echavarria'],
  VEN: ['Jhonattan Vegas'],
  MEX: ['Abraham Ancer', 'Carlos Ortiz'],
};
// Everyone else in the 2024–2026 draft history is American.
export const HISTORY_DEFAULT_COUNTRY = 'USA';

export const GOLFER_COUNTRY = Object.fromEntries(Object.entries(BY_COUNTRY).flatMap(([c, names]) => names.map((n) => [n, c])));

// ESPN's country text (flag alt) → our code.
const ALIASES = {
  'united states': 'USA', usa: 'USA', 'united states of america': 'USA', korea: 'KOR', 'republic of korea': 'KOR', 'korea, republic of': 'KOR',
  taiwan: 'TPE', 'chinese taipei': 'TPE', 'great britain': 'ENG', 'south africa': 'RSA', 'n. ireland': 'NIR',
};
export function countryCode(text) {
  if (!text) return null;
  const t = String(text).trim().toLowerCase();
  if (ALIASES[t]) return ALIASES[t];
  const hit = Object.entries(COUNTRIES).find(([code, [name]]) => name.toLowerCase() === t || code.toLowerCase() === t);
  return hit ? hit[0] : null;
}
export const flagUrl = (code) => (COUNTRIES[code] ? `https://cdnjs.cloudflare.com/ajax/libs/flag-icons/7.5.0/flags/4x3/${COUNTRIES[code][1]}.svg` : null);
