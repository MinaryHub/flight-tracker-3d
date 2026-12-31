import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { resolveAircraftCountry, decodeCallsign } from '../public/aviation-meta.js';

const OPENSKY_STATES_URL = 'https://opensky-network.org/api/states/all';
const OPENSKY_OAUTH_URL = 'https://auth.opensky-network.org/auth/realms/opensky-network/protocol/openid-connect/token';
const ADSBFI_BASE_URL = 'https://opendata.adsb.fi/api/v3';
const ADSBFI_V2_BASE_URL = 'https://opendata.adsb.fi/api/v2';
const ADSBLOL_BASE_URL = 'https://api.adsb.lol/v2';
const FLYITALY_GLOBAL_URL = 'https://api.flyitalyadsb.com/v2/lat/0/lon/0/dist/20040';
const AVIOADSB_BASE_URL = 'https://avioadsb.org/v1';
const UPSTASH_WARMSTART_KEY = 'aeroglobe:live_warmstart:v1';
const UPSTASH_OPENSKY_KEY = 'aeroglobe:opensky_global:v1';
const UPSTASH_HARVEST_LOCK_KEY = 'aeroglobe:lock:harvest:v1';
const MAX_WARMSTART_FLIGHTS = 25000;

const USER_AGENT = 'AeroGlobe3D/1.5 (+https://github.com/MinaryHub/flight-tracker-3d)';

// Planet-wide ICAO aircraft type groups queried via api.adsb.lol/v2/type/{CSV} (no 250NM radius limit).
// 7 grouped calls cover ~260 commercial, cargo, regional, bizjet, GA piston/turboprop, rotorcraft & military types worldwide.
export const GLOBAL_FLEET_TYPE_GROUPS = [
  // G1: Narrowbody Airbus & Boeing mainline workhorses
  'A318,A319,A320,A321,A19N,A20N,A21N,B732,B733,B734,B735,B736,B737,B738,B739,B37M,B38M,B39M,B3XM,B752,B753,B712,MD82,MD83,MD88',
  // G2: Widebody long-haul airliners & heavy cargo freighters
  'B742,B744,B748,B762,B763,B764,B772,B773,B77L,B77W,B788,B789,B78X,A306,A310,A332,A333,A338,A339,A342,A343,A345,A346,A359,A35K,A388,MD11,DC10,IL76,A124,BLCF',
  // G3: Regional jets & commercial turboprops (including CIS/Chinese regional fleets)
  'E170,E75L,E75S,E190,E195,E290,E295,E135,E140,E145,BCS1,BCS3,CRJ1,CRJ2,CRJ7,CRJ9,CRJX,AT43,AT45,AT46,AT72,AT73,AT75,AT76,DH8A,DH8B,DH8C,DH8D,SF34,SB20,SU95,ARJ2,C919,B190,JS32,JS41,SW4,E120,F50,F70,F100,AN12,AN24,AN26,YK40,T154,T204',
  // G4: Business jets
  'C25A,C25B,C25C,C25M,C501,C510,C525,C550,C560,C56X,C650,C680,C68A,C700,C750,CL30,CL35,CL60,GL5T,GLEX,GL7T,G280,GLF4,GLF5,GLF6,GA5C,GA6C,GA7C,G150,E50P,E55P,E545,E550,E35L,FA50,FA7X,FA8X,F900,F2TH,H25B,HA4T,LJ31,LJ35,LJ45,LJ60,LJ75,PC24,PRM1,EA50,HDJT,BE40,GALX,ASTR,SJ30',
  // G5: General Aviation single/twin piston & Cirrus/Cessna/Piper/Mooney/Caravan
  'C150,C152,C162,C170,C172,C177,C180,C182,C185,C206,C208,C210,C310,C340,C402,C404,C414,C421,C425,C441,P28A,P28B,P28R,P28S,P28T,P32R,PA18,PA24,PA27,PA30,PA31,PA32,PA34,PA44,PA46,M20P,M20T,SR20,SR22,S22T,SF50',
  // G6: General Aviation Diamond/Beechcraft/Pilatus/TBM/Vans/Utility & light twins
  'DA20,DA40,DA42,DA50,DA62,BE20,BE30,B350,BE9L,BE9T,BE23,BE33,BE35,BE36,BE55,BE58,BE76,PC12,TBM7,TBM8,TBM9,RV4,RV6,RV7,RV8,RV9,RV10,RV12,RV14,DV20,AT8T,DHC2,DHC3,DHC6,BN2P,KODI,P68,C337,AC90,MU2,PAY2,P180,EPIC,GLID,ULAC',
  // G7: Helicopters, tiltrotors & military transports/trainers/fighters
  'EC20,EC30,EC35,EC45,EC55,AS32,AS50,AS55,AS65,A109,A119,A139,A169,A189,B06,B212,B407,B412,B429,B505,R22,R44,R66,S76,S92,H60,H47,CH47,H500,MD52,EN48,G2CA,C130,C30J,C17,C5M,K35R,KC46,A400,P8,E3TF,E2,T6,T38,TEX2,PC21,V22,EUFI,F16,F15,F18S,F35'
];

// 155-cell seamless global grid (~463km / 250NM radius overlapping circles) grouped by continent/corridor.
// Interleaved round-robin so even partial/early serverless batches immediately cover all continents.
const HUB_REGION_GROUPS = {
  eastAsia: [
    { id: 'KR-N', name: 'Seoul/Incheon', lat: 37.5, lon: 126.9 },
    { id: 'JP-E', name: 'Tokyo/Kanto', lat: 35.7, lon: 139.8 },
    { id: 'CN-E', name: 'Shanghai/Nanjing', lat: 31.2, lon: 121.5 },
    { id: 'CN-N', name: 'Beijing/Tianjin', lat: 39.9, lon: 116.4 },
    { id: 'CN-S', name: 'Guangzhou/HongKong', lat: 22.8, lon: 113.6 },
    { id: 'TW', name: 'Taipei/Taiwan', lat: 24.5, lon: 121.0 },
    { id: 'JP-W', name: 'Osaka/Fukuoka', lat: 34.4, lon: 133.5 },
    { id: 'KR-S', name: 'Busan/Jeju', lat: 34.3, lon: 127.8 },
    { id: 'CN-C', name: 'Wuhan/Zhengzhou', lat: 32.0, lon: 114.0 },
    { id: 'CN-W', name: 'Chengdu/Chongqing', lat: 30.6, lon: 104.1 },
    { id: 'JP-N', name: 'Sapporo/Hokkaido', lat: 43.0, lon: 141.5 },
    { id: 'JP-S', name: 'Okinawa/Ryukyu', lat: 26.2, lon: 127.7 },
    { id: 'CN-NE', name: 'Shenyang/Harbin', lat: 43.8, lon: 125.3 },
    { id: 'CN-NW', name: 'Xian/Lanzhou', lat: 35.0, lon: 107.0 },
    { id: 'CN-SW', name: 'Kunming/Yunnan', lat: 25.0, lon: 102.7 },
    { id: 'CN-XJ', name: 'Urumqi/Xinjiang', lat: 43.8, lon: 87.6 },
    { id: 'CN-SD', name: 'Qingdao/Shandong', lat: 36.1, lon: 120.4 },
    { id: 'CN-FJ', name: 'Fuzhou/Xiamen', lat: 25.9, lon: 119.3 },
    { id: 'MN', name: 'Ulaanbaatar/Mongolia', lat: 47.9, lon: 106.9 },
    { id: 'RU-FE', name: 'Vladivostok/Far East', lat: 43.5, lon: 132.2 }
  ],
  europe: [
    { id: 'UK-S', name: 'London/South UK', lat: 51.5, lon: -0.5 },
    { id: 'DE-W', name: 'Frankfurt/Amsterdam', lat: 50.8, lon: 7.2 },
    { id: 'FR-N', name: 'Paris/Benelux', lat: 49.5, lon: 3.0 },
    { id: 'ES-C', name: 'Madrid/Portugal', lat: 40.2, lon: -4.5 },
    { id: 'IT-N', name: 'Milan/Venice', lat: 45.4, lon: 10.5 },
    { id: 'TR-W', name: 'Istanbul/Ankara', lat: 40.8, lon: 30.0 },
    { id: 'DE-S', name: 'Munich/Zurich/Vienna', lat: 47.8, lon: 11.5 },
    { id: 'UK-N', name: 'Manchester/Scotland', lat: 55.2, lon: -3.2 },
    { id: 'PL', name: 'Warsaw/Prague', lat: 51.5, lon: 19.5 },
    { id: 'GR', name: 'Athens/Aegean', lat: 38.0, lon: 23.8 },
    { id: 'IT-S', name: 'Rome/Naples/Sicily', lat: 40.5, lon: 14.5 },
    { id: 'SE', name: 'Stockholm/Gothenburg', lat: 59.3, lon: 17.8 },
    { id: 'ES-E', name: 'Barcelona/Balearics', lat: 40.8, lon: 2.2 },
    { id: 'FR-S', name: 'Lyon/Marseille', lat: 44.5, lon: 4.5 },
    { id: 'DE-N', name: 'Berlin/Hamburg', lat: 53.0, lon: 12.0 },
    { id: 'NO', name: 'Oslo/Bergen', lat: 60.2, lon: 9.0 },
    { id: 'FI', name: 'Helsinki/Baltics', lat: 60.3, lon: 25.0 },
    { id: 'IE', name: 'Dublin/Ireland', lat: 53.3, lon: -7.5 },
    { id: 'RO', name: 'Bucharest/Budapest', lat: 45.8, lon: 23.0 },
    { id: 'TR-E', name: 'Antalya/Cyprus', lat: 36.2, lon: 34.0 },
    { id: 'ES-S', name: 'Canary Islands', lat: 28.1, lon: -15.4 },
    { id: 'UA-N', name: 'Kyiv/Ukraine', lat: 50.4, lon: 30.5 },
    { id: 'BY', name: 'Minsk/Belarus', lat: 53.9, lon: 27.6 },
    { id: 'RU-MOW', name: 'Moscow/Central Russia', lat: 55.8, lon: 37.6 },
    { id: 'RU-LED', name: 'St Petersburg', lat: 59.9, lon: 30.3 },
    { id: 'RU-KZN', name: 'Kazan/Volga', lat: 55.8, lon: 49.1 },
    { id: 'RU-SVX', name: 'Yekaterinburg/Urals', lat: 56.8, lon: 60.6 },
    { id: 'RU-OVB', name: 'Novosibirsk/West Siberia', lat: 55.0, lon: 82.9 },
    { id: 'RU-KJA', name: 'Krasnoyarsk/Central Siberia', lat: 56.0, lon: 92.9 },
    { id: 'RU-IKT', name: 'Irkutsk/Baikal', lat: 52.3, lon: 104.3 },
    { id: 'GE-AZ', name: 'Tbilisi/Baku Caucasus Corridor', lat: 41.0, lon: 47.4 }
  ],
  northAmerica: [
    { id: 'US-NE', name: 'New York/Boston', lat: 41.2, lon: -73.0 },
    { id: 'US-SOCAL', name: 'Los Angeles/San Diego', lat: 33.9, lon: -118.2 },
    { id: 'US-GL', name: 'Chicago/Detroit', lat: 42.0, lon: -86.5 },
    { id: 'US-TXN', name: 'Dallas/Oklahoma', lat: 33.2, lon: -97.0 },
    { id: 'US-FL', name: 'Miami/Orlando', lat: 27.0, lon: -81.0 },
    { id: 'US-SE', name: 'Atlanta/Nashville', lat: 34.0, lon: -84.5 },
    { id: 'US-CO', name: 'Denver/Rockies', lat: 39.8, lon: -105.0 },
    { id: 'US-NOCAL', name: 'San Francisco/Reno', lat: 38.0, lon: -122.0 },
    { id: 'CA-E', name: 'Toronto/Montreal', lat: 44.5, lon: -77.0 },
    { id: 'US-MA', name: 'Washington/Charlotte', lat: 37.2, lon: -78.5 },
    { id: 'US-NW', name: 'Seattle/Portland', lat: 46.8, lon: -122.3 },
    { id: 'US-AZ', name: 'Phoenix/Las Vegas', lat: 34.5, lon: -112.8 },
    { id: 'MX-C', name: 'Mexico City/Guadalajara', lat: 19.6, lon: -99.5 },
    { id: 'US-TXS', name: 'Houston/New Orleans', lat: 29.8, lon: -94.5 },
    { id: 'CA-W', name: 'Vancouver/Calgary', lat: 50.5, lon: -118.5 },
    { id: 'US-MN', name: 'Minneapolis/North Plains', lat: 45.0, lon: -94.0 },
    { id: 'US-MW', name: 'Kansas City/St Louis', lat: 38.8, lon: -93.0 },
    { id: 'US-UT', name: 'Salt Lake/Idaho', lat: 41.5, lon: -112.0 },
    { id: 'CA-C', name: 'Winnipeg/Central CA', lat: 49.9, lon: -97.2 },
    { id: 'US-AK', name: 'Anchorage/Alaska', lat: 61.2, lon: -150.0 },
    { id: 'MX-E', name: 'Cancun/Yucatan', lat: 21.0, lon: -87.0 },
    { id: 'CAR-E', name: 'Puerto Rico/Caribbean', lat: 18.4, lon: -66.0 },
    { id: 'CAR-W', name: 'Panama/Costa Rica', lat: 9.5, lon: -81.0 },
    { id: 'CA-ATL', name: 'Halifax/Nova Scotia NAT', lat: 44.9, lon: -63.5 },
    { id: 'CA-AB', name: 'Edmonton/Northern Alberta', lat: 53.5, lon: -113.5 },
    { id: 'CA-QC', name: 'Quebec/Saguenay', lat: 47.5, lon: -71.2 },
    { id: 'MX-N', name: 'Monterrey/North Mexico', lat: 25.7, lon: -100.3 },
    { id: 'MX-NW', name: 'Baja/Cabo/Sonora', lat: 24.5, lon: -110.3 },
    { id: 'CAR-CU', name: 'Havana/Cuba Corridor', lat: 22.8, lon: -81.8 },
    { id: 'CAR-DO', name: 'Santo Domingo/Hispaniola', lat: 18.5, lon: -69.9 }
  ],
  seSouthAsia: [
    { id: 'SEA-MY', name: 'Singapore/Kuala Lumpur', lat: 2.2, lon: 103.0 },
    { id: 'IN-N', name: 'Delhi/North India', lat: 28.5, lon: 77.2 },
    { id: 'SEA-TH', name: 'Bangkok/Myanmar', lat: 14.0, lon: 100.5 },
    { id: 'IN-W', name: 'Mumbai/Ahmedabad', lat: 19.8, lon: 73.0 },
    { id: 'SEA-VN', name: 'Hanoi/Ho Chi Minh', lat: 14.5, lon: 107.0 },
    { id: 'SEA-PH', name: 'Manila/Cebu', lat: 13.0, lon: 122.0 },
    { id: 'IN-S', name: 'Bengaluru/Chennai/SriLanka', lat: 12.5, lon: 78.5 },
    { id: 'SEA-IDW', name: 'Jakarta/Java', lat: -6.5, lon: 108.0 },
    { id: 'IN-E', name: 'Kolkata/Dhaka', lat: 22.8, lon: 88.5 },
    { id: 'SEA-IDE', name: 'Bali/Sulawesi', lat: -7.5, lon: 116.0 },
    { id: 'PK', name: 'Karachi/Lahore', lat: 28.0, lon: 70.0 },
    { id: 'NP', name: 'Kathmandu/Himalaya', lat: 27.7, lon: 85.3 },
    { id: 'IN-C', name: 'Hyderabad/Central India', lat: 17.8, lon: 78.5 },
    { id: 'MM', name: 'Yangon/Bay of Bengal', lat: 16.8, lon: 96.2 },
    { id: 'SEA-SUM', name: 'Medan/Sumatra', lat: 3.6, lon: 98.7 },
    { id: 'SEA-BOR', name: 'Kota Kinabalu/Borneo', lat: 5.9, lon: 116.1 },
    { id: 'SEA-CEL', name: 'Makassar/Sulawesi', lat: -5.1, lon: 119.5 }
  ],
  middleEast: [
    { id: 'ME-AE', name: 'Dubai/Doha/Muscat', lat: 25.0, lon: 54.5 },
    { id: 'ME-SA', name: 'Riyadh/Jeddah', lat: 24.0, lon: 44.0 },
    { id: 'ME-IL', name: 'Cairo/Amman/Levant', lat: 30.5, lon: 33.5 },
    { id: 'IR-N', name: 'Tehran/North Iran', lat: 35.7, lon: 51.4 },
    { id: 'IR-S', name: 'Shiraz/Persian Gulf North', lat: 29.5, lon: 52.6 },
    { id: 'IQ', name: 'Baghdad/Iraq Corridor', lat: 33.3, lon: 44.4 },
    { id: 'ME-JED', name: 'Jeddah/Red Sea', lat: 21.5, lon: 39.2 },
    { id: 'ME-OM', name: 'Muscat/Oman', lat: 23.6, lon: 58.5 },
    { id: 'KZ-ALA', name: 'Almaty/East Kazakhstan', lat: 43.3, lon: 77.0 },
    { id: 'KZ-NQZ', name: 'Astana/Central Steppe', lat: 51.0, lon: 71.5 },
    { id: 'UZ-TAS', name: 'Tashkent/Silk Road', lat: 41.3, lon: 69.3 }
  ],
  oceania: [
    { id: 'AU-SYD', name: 'Sydney/Brisbane', lat: -31.0, lon: 151.5 },
    { id: 'AU-MEL', name: 'Melbourne/Adelaide', lat: -37.2, lon: 143.0 },
    { id: 'NZ', name: 'Auckland/Wellington', lat: -38.5, lon: 175.0 },
    { id: 'AU-PER', name: 'Perth/West Australia', lat: -31.9, lon: 116.0 },
    { id: 'AU-DRW', name: 'Darwin/Timor Sea Gateway', lat: -12.4, lon: 130.9 },
    { id: 'AU-BNE', name: 'Brisbane/Gold Coast', lat: -27.4, lon: 153.1 },
    { id: 'AU-CNS', name: 'Cairns/North Queensland', lat: -16.9, lon: 145.8 },
    { id: 'AU-ASP', name: 'Alice Springs/Outback', lat: -23.8, lon: 133.9 },
    { id: 'NZ-S', name: 'Christchurch/South Island', lat: -43.5, lon: 172.5 }
  ],
  southAmerica: [
    { id: 'SA-BR1', name: 'Sao Paulo/Rio', lat: -23.2, lon: -45.5 },
    { id: 'SA-CO', name: 'Bogota/Medellin', lat: 5.0, lon: -74.5 },
    { id: 'SA-AR', name: 'Buenos Aires/Montevideo', lat: -34.6, lon: -58.4 },
    { id: 'SA-PE', name: 'Lima/Quito', lat: -10.0, lon: -77.5 },
    { id: 'SA-CL', name: 'Santiago/Chile', lat: -33.4, lon: -70.7 },
    { id: 'SA-BR2', name: 'Brasilia/Salvador', lat: -15.0, lon: -44.0 },
    { id: 'SA-REC', name: 'Recife/Fortaleza Gateway', lat: -7.2, lon: -35.8 },
    { id: 'SA-MAO', name: 'Manaus/Amazon Airway', lat: -3.1, lon: -60.0 },
    { id: 'SA-POA', name: 'Porto Alegre/South Brazil', lat: -30.0, lon: -51.2 },
    { id: 'SA-VE', name: 'Caracas/Venezuela', lat: 10.5, lon: -66.9 },
    { id: 'SA-BO', name: 'Santa Cruz/La Paz Bolivia', lat: -17.4, lon: -64.5 }
  ],
  africa: [
    { id: 'AF-ZA1', name: 'Johannesburg/Pretoria', lat: -26.1, lon: 28.2 },
    { id: 'AF-MA', name: 'Casablanca/Algiers', lat: 34.5, lon: -3.0 },
    { id: 'AF-ET', name: 'Addis Ababa/Nairobi', lat: 4.0, lon: 37.8 },
    { id: 'AF-NG', name: 'Lagos/West Africa', lat: 6.5, lon: 3.4 },
    { id: 'AF-ZA2', name: 'Cape Town', lat: -33.9, lon: 18.6 },
    { id: 'AF-SN', name: 'Dakar/West Africa Gateway', lat: 14.7, lon: -17.4 },
    { id: 'AF-GH', name: 'Accra/Abidjan', lat: 5.6, lon: -1.5 },
    { id: 'AF-TN', name: 'Tunis/Central Med', lat: 36.8, lon: 10.2 },
    { id: 'AF-SD', name: 'Khartoum/Red Sea West', lat: 15.6, lon: 32.5 },
    { id: 'AF-TZ', name: 'Dar es Salaam/East Africa', lat: -6.8, lon: 39.3 },
    { id: 'AF-AO', name: 'Luanda/Angola', lat: -8.8, lon: 13.2 }
  ],
  oceanic: [
    { id: 'PAC-HI', name: 'Honolulu/Hawaii', lat: 21.3, lon: -157.9, gateway: true, maskRadiusKm: 150 },
    { id: 'ATL-IS', name: 'Reykjavik/Iceland', lat: 64.0, lon: -22.6, gateway: true, maskRadiusKm: 150 },
    { id: 'PAC-GU', name: 'Guam/Micronesia', lat: 13.5, lon: 144.8, gateway: true, maskRadiusKm: 150 },
    { id: 'ATL-AZ', name: 'Azores/Mid-Atlantic', lat: 38.5, lon: -28.0, gateway: true, maskRadiusKm: 150 },
    { id: 'IO-MV', name: 'Maldives/Indian Ocean', lat: 4.2, lon: 73.5, gateway: true, maskRadiusKm: 150 },
    { id: 'PAC-CA-W', name: 'California Oceanic Gateway', lat: 35.5, lon: -124.5, gateway: true, maskRadiusKm: 150 },
    { id: 'ATL-NL', name: 'Newfoundland/Gander', lat: 48.9, lon: -54.6, gateway: true, maskRadiusKm: 150 },
    { id: 'PAC-JP-E', name: 'East Hokkaido/Kurile Gateway', lat: 43.5, lon: 146.0, gateway: true, maskRadiusKm: 150 },
    { id: 'ATL-BM', name: 'Bermuda/W-Atlantic', lat: 32.3, lon: -64.8, gateway: true, maskRadiusKm: 150 },
    { id: 'PAC-AK-W', name: 'Aleutians/Bering Gateway', lat: 53.9, lon: -166.5, gateway: true, maskRadiusKm: 150 },
    { id: 'ATL-GL', name: 'Greenland/Nuuk', lat: 64.2, lon: -51.7, gateway: true, maskRadiusKm: 150 },
    { id: 'IO-MU', name: 'Mauritius/Reunion', lat: -20.3, lon: 57.5, gateway: true, maskRadiusKm: 150 },
    { id: 'ATL-CV', name: 'Cape Verde/South Atlantic Gateway', lat: 16.7, lon: -22.9, gateway: true, maskRadiusKm: 150 },
    { id: 'PAC-FJ', name: 'Fiji/South Pacific', lat: -17.8, lon: 177.5, gateway: true, maskRadiusKm: 150 },
    { id: 'PAC-PF', name: 'Tahiti/French Polynesia', lat: -17.5, lon: -149.6, gateway: true, maskRadiusKm: 150 }
  ]
};

// Dedicated mid-ocean Satcom ADS-C (JAERO), HFDL, island & shipborne receiver corridor cells.
// Kept separate from GLOBAL_LIVE_HUBS so sparse satellite pings never create terrestrial coverage masks.
export const OCEANIC_CORRIDOR_HUBS = [
  // North & Central Pacific (NOPAC / PACOTS / Transpacific Great Circle)
  { id: 'OCN-NPAC-W', name: 'Kuril-North Pacific West', lat: 45.5, lon: 156.0, oceanicCorridor: true },
  { id: 'OCN-NPAC-C1', name: 'Western Aleutian/Shemya Corridor', lat: 48.5, lon: 171.0, oceanicCorridor: true },
  { id: 'OCN-NPAC-C2', name: 'Central Aleutian/Adak Corridor', lat: 49.0, lon: -174.0, oceanicCorridor: true },
  { id: 'OCN-NPAC-E', name: 'Gulf of Alaska/East NOPAC', lat: 45.5, lon: -142.0, oceanicCorridor: true },
  { id: 'OCN-CPAC-WK', name: 'Wake Island/West-Central Pacific', lat: 19.3, lon: 166.6, oceanicCorridor: true },
  { id: 'OCN-CPAC-MW', name: 'Midway Atoll/Central Pacific', lat: 28.2, lon: -177.4, oceanicCorridor: true },
  { id: 'OCN-CPAC-HIW', name: 'Hawaii West Approach', lat: 24.0, lon: -168.0, oceanicCorridor: true },
  { id: 'OCN-CPAC-HIE', name: 'California-Hawaii Mid-Corridor', lat: 27.5, lon: -140.0, oceanicCorridor: true },
  // Equatorial & South Pacific
  { id: 'OCN-SPAC-EQ', name: 'Line Islands/Kiritimati Transpacific', lat: 2.0, lon: -160.0, oceanicCorridor: true },
  { id: 'OCN-SPAC-SW', name: 'New Caledonia/Coral Sea', lat: -23.5, lon: 166.5, oceanicCorridor: true },
  { id: 'OCN-SPAC-SC', name: 'Tonga-Auckland Oceanic Corridor', lat: -27.0, lon: -165.0, oceanicCorridor: true },
  // North & Mid Atlantic (NAT-OTS & Europe-Americas)
  { id: 'OCN-NAT-W', name: 'NAT West (Gander Oceanic)', lat: 52.5, lon: -43.0, oceanicCorridor: true },
  { id: 'OCN-NAT-C', name: 'NAT Central (Mid-North Atlantic)', lat: 55.5, lon: -30.0, oceanicCorridor: true },
  { id: 'OCN-NAT-E', name: 'NAT East (Shanwick Oceanic)', lat: 52.5, lon: -16.5, oceanicCorridor: true },
  { id: 'OCN-MATL-W', name: 'New York Oceanic West-Atlantic', lat: 28.0, lon: -49.0, oceanicCorridor: true },
  { id: 'OCN-MATL-E', name: 'Santa Maria Mid-Atlantic', lat: 25.0, lon: -33.0, oceanicCorridor: true },
  // South Atlantic (EUR-SAM)
  { id: 'OCN-SATL-ITCZ', name: 'Equatorial Atlantic (EUR-SAM)', lat: 4.5, lon: -27.5, oceanicCorridor: true },
  { id: 'OCN-SATL-FN', name: 'Fernando de Noronha/Natal Oceanic', lat: -3.85, lon: -32.4, oceanicCorridor: true },
  { id: 'OCN-SATL-AS', name: 'Ascension Island/South Atlantic', lat: -7.95, lon: -14.4, oceanicCorridor: true },
  // Indian Ocean & Polar Crossings
  { id: 'OCN-IO-DG', name: 'Diego Garcia/Central Indian Ocean', lat: -7.3, lon: 72.4, oceanicCorridor: true },
  { id: 'OCN-IO-CC', name: 'Cocos-Christmas Kangaroo Corridor', lat: -12.2, lon: 96.8, oceanicCorridor: true },
  { id: 'OCN-ARC-SV', name: 'Svalbard/Trans-Polar Corridor', lat: 78.2, lon: 15.6, oceanicCorridor: true }
];

export function buildInterleavedGlobalHubs(groups) {
  const keys = Object.keys(groups);
  const cursors = Object.fromEntries(keys.map((k) => [k, 0]));
  const total = keys.reduce((sum, k) => sum + groups[k].length, 0);
  const cycle = [
    'eastAsia', 'europe', 'northAmerica', 'seSouthAsia',
    'eastAsia', 'europe', 'northAmerica', 'middleEast',
    'eastAsia', 'europe', 'northAmerica', 'oceania',
    'eastAsia', 'europe', 'northAmerica', 'southAmerica',
    'eastAsia', 'europe', 'northAmerica', 'africa',
    'eastAsia', 'europe', 'northAmerica', 'oceanic'
  ];
  const out = [];
  let idx = 0;
  let guard = 0;
  while (out.length < total && guard < total * cycle.length * 2) {
    const k = cycle[idx % cycle.length];
    idx++;
    guard++;
    const list = groups[k];
    if (list && cursors[k] < list.length) {
      out.push(list[cursors[k]++]);
    }
  }
  return out;
}

export const GLOBAL_LIVE_HUBS = buildInterleavedGlobalHubs(HUB_REGION_GROUPS);

function isOceanicPositionSource(posSrc) {
  return posSrc === 'ADSC' || posSrc === 'ADS-C' || posSrc === 'HFDL' || posSrc === 'SATCOM' || posSrc === 'JAERO';
}

/**
 * Parse a raw 17-element OpenSky state vector array into a normalized live ADS-B flight object.
 */
export function parseOpenSkyStateVector(vec, nowSec = Math.floor(Date.now() / 1000)) {
  if (!Array.isArray(vec) || vec.length < 12) return null;
  const lon = vec[5];
  const lat = vec[6];
  if (typeof lat !== 'number' || typeof lon !== 'number' || Number.isNaN(lat) || Number.isNaN(lon)) {
    return null;
  }

  const icao24 = String(vec[0] || '').trim().toLowerCase();
  if (!icao24) return null;

  const callsign = String(vec[1] || '').trim() || icao24.toUpperCase();
  const country = resolveAircraftCountry(icao24, '', vec[2]);
  const csInfo = decodeCallsign(callsign);
  const lastContact = typeof vec[4] === 'number' ? vec[4] : nowSec;
  const baroAltM = typeof vec[7] === 'number' ? vec[7] : (typeof vec[13] === 'number' ? vec[13] : 0);
  const velocityMs = typeof vec[9] === 'number' ? vec[9] : 0;
  const heading = typeof vec[10] === 'number' ? ((vec[10] % 360) + 360) % 360 : 0;
  const verticalRateMs = typeof vec[11] === 'number' ? vec[11] : 0;
  const squawk = vec[14] ? String(vec[14]).trim() : '----';

  const altitudeM = Math.max(0, Math.round(baroAltM));
  const altitudeFt = Math.round(altitudeM * 3.28084);
  const speedKts = Math.round(velocityMs * 1.94384);
  const speedKmh = Math.round(velocityMs * 3.6);
  const verticalRateFpm = Math.round(verticalRateMs * 196.85);
  const isLiftoff = speedKts >= 95 && verticalRateFpm >= 250;
  const onGround = Boolean(vec[8]) && !isLiftoff;

  const geomAltM = typeof vec[13] === 'number' ? Math.max(0, Math.round(vec[13])) : null;
  const altGeomFt = geomAltM !== null ? Math.round(geomAltM * 3.28084) : null;
  const posSourceMap = { 0: 'ADS-B', 1: 'ASTERIX', 2: 'MLAT', 3: 'FLARM' };
  const positionSource = typeof vec[16] === 'number' ? (posSourceMap[vec[16]] || 'ADS-B') : 'ADS-B';

  return {
    icao24,
    callsign,
    iataFlight: csInfo?.iataFlight || null,
    airlineName: csInfo?.airlineKo || csInfo?.airlineEn || null,
    originCountry: country.nameKo,
    countryFlag: country.flag,
    countryIso: country.iso,
    aircraftType: 'ADS-B',
    aircraftLabel: 'Live Transponder',
    registration: icao24.toUpperCase(),
    squawk,
    lat: Number(lat.toFixed(4)),
    lon: Number(lon.toFixed(4)),
    altitudeM,
    altitudeFt,
    altGeomFt,
    speedMs: Number(velocityMs.toFixed(1)),
    speedKts,
    speedKmh,
    heading: Number(heading.toFixed(1)),
    verticalRateMs: Number(verticalRateMs.toFixed(2)),
    verticalRateFpm,
    onGround,
    positionSource,
    category: null,
    mach: null,
    ias: null,
    tas: null,
    navAltFt: null,
    navQnh: null,
    oat: null,
    windDir: null,
    windSpeedKts: null,
    emergency: null,
    year: null,
    rssi: null,
    messages: null,
    source: 'opensky',
    lastContact
  };
}

/**
 * Parse an ADS-B Exchange v2 / adsb.fi v3 / adsb.lol v2 / FlyItalyADSB aircraft object.
 */
export function parseAdsbFiAircraft(ac, nowSec = Math.floor(Date.now() / 1000), source = 'adsbfi') {
  if (!ac || typeof ac.lat !== 'number' || typeof ac.lon !== 'number') return null;
  if (Number.isNaN(ac.lat) || Number.isNaN(ac.lon)) return null;
  const icao24 = String(ac.hex || '').trim().toLowerCase();
  if (!icao24) return null;

  const speedKts = typeof ac.gs === 'number' ? Math.round(ac.gs) : 0;
  const verticalRateFpm = typeof ac.baro_rate === 'number'
    ? Math.round(ac.baro_rate)
    : (typeof ac.geom_rate === 'number' ? Math.round(ac.geom_rate) : 0);
  const verticalRateMs = Number((verticalRateFpm * 0.00508).toFixed(2));
  // Preserve aircraft accelerating through takeoff roll (>=85 kts) or rotating (+300 fpm) before WOW switch flips
  const isTakeoffRollOrLiftoff = speedKts >= 85 || verticalRateFpm >= 300;
  const onGround = !isTakeoffRollOrLiftoff && (ac.alt_baro === 'ground' || (ac.alt_baro === 0 && speedKts < 45));
  const altFtRaw = typeof ac.alt_baro === 'number'
    ? ac.alt_baro
    : (typeof ac.alt_geom === 'number' ? ac.alt_geom : 0);
  const altitudeFt = Math.max(0, Math.round(altFtRaw));
  const altitudeM = Math.round(altitudeFt * 0.3048);
  const altGeomFt = typeof ac.alt_geom === 'number' ? Math.max(0, Math.round(ac.alt_geom)) : null;

  const speedMs = Number((speedKts * 0.514444).toFixed(1));
  const speedKmh = Math.round(speedKts * 1.852);
  const heading = typeof ac.track === 'number'
    ? ((ac.track % 360) + 360) % 360
    : (typeof ac.true_heading === 'number' ? ((ac.true_heading % 360) + 360) % 360 : 0);

  const callsign = String(ac.flight || '').trim() || String(ac.r || '').trim() || icao24.toUpperCase();
  const registration = String(ac.r || icao24.toUpperCase()).trim();
  const country = resolveAircraftCountry(icao24, registration, '');
  const csInfo = decodeCallsign(callsign);
  const seenSec = typeof ac.seen_pos === 'number'
    ? Math.max(0, Math.round(ac.seen_pos))
    : (typeof ac.seen === 'number' ? Math.max(0, Math.round(ac.seen)) : 0);

  const navAltFt = typeof ac.nav_altitude_mcp === 'number'
    ? Math.round(ac.nav_altitude_mcp)
    : (typeof ac.nav_altitude_fms === 'number' ? Math.round(ac.nav_altitude_fms) : null);

  const positionSource = ac.type ? String(ac.type).toUpperCase().replace('_ICAO', '') : 'ADS-B';
  const oceanicContact = isOceanicPositionSource(positionSource);

  const out = {
    icao24,
    callsign,
    iataFlight: csInfo?.iataFlight || null,
    airlineName: csInfo?.airlineKo || String(ac.ownOp || '').trim() || null,
    originCountry: country.nameKo,
    countryFlag: country.flag,
    countryIso: country.iso,
    aircraftType: String(ac.t || 'ADS-B').trim(),
    aircraftLabel: String(ac.desc || ac.t || 'Live Transponder').trim(),
    registration,
    squawk: ac.squawk ? String(ac.squawk).trim() : '----',
    lat: Number(ac.lat.toFixed(4)),
    lon: Number(ac.lon.toFixed(4)),
    altitudeM,
    altitudeFt,
    altGeomFt,
    speedMs,
    speedKts,
    speedKmh,
    heading: Number(heading.toFixed(1)),
    verticalRateMs,
    verticalRateFpm,
    onGround,
    positionSource,
    category: ac.category ? String(ac.category).trim() : null,
    mach: typeof ac.mach === 'number' ? Number(ac.mach.toFixed(3)) : null,
    ias: typeof ac.ias === 'number' ? Math.round(ac.ias) : null,
    tas: typeof ac.tas === 'number' ? Math.round(ac.tas) : null,
    navAltFt,
    navQnh: typeof ac.nav_qnh === 'number' ? Number(ac.nav_qnh.toFixed(1)) : null,
    oat: typeof ac.oat === 'number' ? Math.round(ac.oat) : (typeof ac.tat === 'number' ? Math.round(ac.tat) : null),
    windDir: typeof ac.wd === 'number' ? Math.round(ac.wd) : null,
    windSpeedKts: typeof ac.ws === 'number' ? Math.round(ac.ws) : null,
    emergency: ac.emergency && ac.emergency !== 'none' ? String(ac.emergency) : null,
    isMilitary: Boolean((ac.dbFlags || 0) & 1),
    year: ac.year ? String(ac.year).trim() : null,
    rssi: typeof ac.rssi === 'number' ? Number(ac.rssi.toFixed(1)) : null,
    messages: typeof ac.messages === 'number' ? ac.messages : null,
    source,
    lastContact: Math.max(0, nowSec - seenSec)
  };
  if (oceanicContact) out.oceanicContact = true;
  if (seenSec > 5) out.seenPosSec = seenSec;
  return out;
}

/**
 * Great-circle surface distance in kilometers between two WGS84 lat/lon coordinates.
 */
export function haversineKm(lat1, lon1, lat2, lon2) {
  const deg2rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * deg2rad;
  const dLon = (lon2 - lon1) * deg2rad;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * deg2rad) * Math.cos(lat2 * deg2rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
}

/**
 * Parse genuine real-time oceanic & long-range datalink positions from AvioADSB
 * (/v1/adsc reports[] and /v1/acars?type=hfdl,satcom messages[]).
 * Strictly pure received FMS/transponder positions — zero estimation or dead-reckoning.
 */
export function parseAvioAdsbDatalinkPayload(data, nowSec = Math.floor(Date.now() / 1000), callsignToIcao = null) {
  const list = Array.isArray(data?.reports)
    ? data.reports
    : (Array.isArray(data?.messages) ? data.messages : []);
  if (list.length === 0) return [];

  const byIcao = new Map();
  for (let i = 0; i < list.length; i++) {
    const entry = list[i];
    if (!entry || typeof entry !== 'object') continue;

    const rawHex = String(entry.hex || '').trim().toLowerCase().replace(/^~/, '');
    const rawCall = String(entry.adsb?.flight || entry.adsc?.flight_id || entry.flight || '').trim().toUpperCase();
    let icao24 = /^[0-9a-f]{6}$/.test(rawHex) ? rawHex : '';
    if (!icao24 && rawCall && callsignToIcao instanceof Map) {
      const resolved = callsignToIcao.get(rawCall);
      if (resolved && /^[0-9a-f]{6}$/.test(String(resolved).toLowerCase())) {
        icao24 = String(resolved).toLowerCase();
      }
    }
    if (!icao24) continue;

    let lat = null;
    let lon = null;
    let altitudeFt = 0;
    let speedKts = 0;
    let heading = 0;
    let verticalRateFpm = 0;
    let mach = null;
    let windSpeedKts = null;
    let windDir = null;
    let oat = null;
    let positionSource = 'ADSC';
    let oceanicContact = true;
    let lastContact = nowSec;

    const adsb = entry.adsb;
    const adsc = entry.adsc;
    const adsbSeen = adsb ? Number(adsb.seen_pos ?? adsb.seen ?? 0) : Infinity;

    if (adsb && typeof adsb.lat === 'number' && typeof adsb.lon === 'number' &&
      Number.isFinite(adsb.lat) && Number.isFinite(adsb.lon) && adsbSeen <= 90) {
      if (adsb.alt_baro === 'ground') continue;
      lat = adsb.lat;
      lon = adsb.lon;
      altitudeFt = typeof adsb.alt_baro === 'number' ? Math.max(0, Math.round(adsb.alt_baro)) : 0;
      speedKts = Math.max(0, Math.round(Number(adsb.gs) || 0));
      heading = ((Number(adsb.track) || 0) % 360 + 360) % 360;
      verticalRateFpm = Math.round(Number(adsb.baro_rate) || 0);
      positionSource = 'ADS-B';
      oceanicContact = false;
      const seenSec = Math.max(0, Math.round(Number.isFinite(adsbSeen) ? adsbSeen : 0));
      lastContact = Math.max(0, nowSec - seenSec);
    } else if (adsc && typeof adsc.lat === 'number' && typeof adsc.lon === 'number' &&
      Number.isFinite(adsc.lat) && Number.isFinite(adsc.lon)) {
      lat = adsc.lat;
      lon = adsc.lon;
      altitudeFt = Math.max(0, Math.round(Number(adsc.alt_ft) || 0));
      speedKts = Math.max(0, Math.round(Number(adsc.earth_ref?.ground_speed_kt) || 0));
      const rawTrack = adsc.earth_ref?.true_track ?? adsc.air_ref?.true_heading ?? 0;
      heading = ((Number(rawTrack) || 0) % 360 + 360) % 360;
      verticalRateFpm = Math.round(Number(adsc.earth_ref?.vertical_rate_fpm) || 0);
      mach = typeof adsc.air_ref?.mach === 'number' ? Number(adsc.air_ref.mach.toFixed(3)) : null;
      windSpeedKts = typeof adsc.meteo?.wind_speed_kt === 'number' ? Math.round(adsc.meteo.wind_speed_kt) : null;
      windDir = typeof adsc.meteo?.wind_dir === 'number' ? Math.round(adsc.meteo.wind_dir) : null;
      oat = typeof adsc.meteo?.temp_c === 'number' ? Number(adsc.meteo.temp_c.toFixed(1)) : null;
      positionSource = 'ADSC';
      oceanicContact = true;
      const ts = Number(adsc.timestamp || entry.received || entry.timestamp || nowSec);
      lastContact = Math.min(nowSec, Math.max(0, Math.round(Number.isFinite(ts) ? ts : nowSec)));
    } else if (typeof entry.lat === 'number' && typeof entry.lon === 'number' &&
      Number.isFinite(entry.lat) && Number.isFinite(entry.lon)) {
      lat = entry.lat;
      lon = entry.lon;
      altitudeFt = typeof entry.alt === 'number' ? Math.max(0, Math.round(entry.alt)) : 0;
      speedKts = 0;
      heading = 0;
      verticalRateFpm = 0;
      const rawLink = String(entry.type || entry.link || 'HFDL').trim().toUpperCase();
      positionSource = rawLink.includes('SAT') ? 'SATCOM' : (rawLink.includes('ADSC') ? 'ADSC' : 'HFDL');
      oceanicContact = true;
      const ts = Number(entry.timestamp || entry.received || nowSec);
      lastContact = Math.min(nowSec, Math.max(0, Math.round(Number.isFinite(ts) ? ts : nowSec)));
    } else {
      continue;
    }

    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    if (Math.abs(lat) < 0.001 && Math.abs(lon) < 0.001) continue;
    const ageSec = Math.max(0, nowSec - lastContact);
    if (ageSec > 25 * 60) continue;

    const existing = byIcao.get(icao24);
    if (existing && existing.lastContact >= lastContact) continue;

    const altitudeM = Math.round(altitudeFt * 0.3048);
    const speedMs = Number((speedKts * 0.514444).toFixed(1));
    const speedKmh = Math.round(speedKts * 1.852);
    const verticalRateMs = Number((verticalRateFpm * 0.00508).toFixed(2));
    const callsign = rawCall || icao24.toUpperCase();
    const registration = String(entry.tail || icao24.toUpperCase()).trim();
    const aircraftType = String(entry.t || 'ADS-B').trim() || 'ADS-B';
    const aircraftLabel = String(entry.desc || (aircraftType !== 'ADS-B' ? aircraftType : 'Oceanic Datalink')).trim();
    const country = resolveAircraftCountry(icao24, registration, '');
    const csInfo = decodeCallsign(callsign);

    const out = {
      icao24,
      callsign,
      iataFlight: csInfo?.iataFlight || null,
      airlineName: csInfo?.airlineKo || null,
      originCountry: country.nameKo,
      countryFlag: country.flag,
      countryIso: country.iso,
      aircraftType,
      aircraftLabel,
      registration,
      squawk: '----',
      lat: Number(lat.toFixed(4)),
      lon: Number(lon.toFixed(4)),
      altitudeM,
      altitudeFt,
      altGeomFt: null,
      speedMs,
      speedKts,
      speedKmh,
      heading: Number(heading.toFixed(1)),
      verticalRateMs,
      verticalRateFpm,
      onGround: false,
      positionSource,
      category: null,
      mach,
      ias: null,
      tas: null,
      navAltFt: null,
      navQnh: null,
      oat,
      windDir,
      windSpeedKts,
      emergency: null,
      isMilitary: false,
      year: null,
      rssi: null,
      messages: null,
      source: 'avioadsb',
      lastContact
    };
    if (oceanicContact) out.oceanicContact = true;
    if (ageSec > 5) out.seenPosSec = ageSec;
    byIcao.set(icao24, out);
  }

  return Array.from(byIcao.values());
}

export class LiveAdsbClient {
  constructor(options = {}) {
    this.username = options.username || process.env.OPENSKY_USERNAME || '';
    this.password = options.password || process.env.OPENSKY_PASSWORD || '';
    this.clientId = options.clientId || process.env.OPENSKY_CLIENT_ID || '';
    this.clientSecret = options.clientSecret || process.env.OPENSKY_CLIENT_SECRET || '';
    this.flyItalyKey = options.flyItalyKey || process.env.FLYITALY_API_KEY || '';
    this.flyItalyGlobal = String(options.flyItalyGlobal ?? process.env.FLYITALY_GLOBAL ?? '').toLowerCase() === 'true';

    // Optional free community keys & whole-world feeder snapshot endpoints
    this.adsbLolApiKey = String(options.adsbLolApiKey ?? process.env.ADSBLOL_API_KEY ?? '').trim();
    this.avioAdsbKey = String(options.avioAdsbKey ?? process.env.AVIOADSB_API_KEY ?? '').trim();
    this.avioAdsbGlobal = String(options.avioAdsbGlobal ?? process.env.AVIOADSB_GLOBAL ?? '').toLowerCase() === 'true';
    const fiSnapFlag = String(options.adsbFiFeederSnapshot ?? process.env.ADSBFI_FEEDER_SNAPSHOT ?? '').toLowerCase() === 'true';
    this.adsbFiSnapshotUrl = String(
      options.adsbFiSnapshotUrl ?? process.env.ADSBFI_SNAPSHOT_URL ?? (fiSnapFlag ? 'https://opendata.adsb.fi/api/v2/snapshot' : '')
    ).trim();
    const lolSnapFlag = String(options.adsbLolFeederSnapshot ?? process.env.ADSBLOL_FEEDER_SNAPSHOT ?? '').toLowerCase() === 'true';
    this.adsbLolSnapshotUrl = String(
      options.adsbLolSnapshotUrl ?? process.env.ADSBLOL_SNAPSHOT_URL ?? (lolSnapFlag ? 'https://re-api.adsb.lol/?all_with_pos' : '')
    ).trim();
    this.feederSnapshotIntervalMs = Number(options.feederSnapshotIntervalMs || 32_000);
    this.lastFeederSnapshotMs = 0;

    this.serverless = Boolean(options.serverless ?? (process.env.VERCEL === '1'));
    const hasPollOverride = options.pollIntervalMs !== undefined || process.env.OPENSKY_POLL_INTERVAL_MS !== undefined;
    const hasAuthAtInit = Boolean((this.clientId && this.clientSecret) || (this.username && this.password));
    this.pollIntervalMs = Number(
      hasPollOverride
        ? (options.pollIntervalMs || process.env.OPENSKY_POLL_INTERVAL_MS)
        : (this.serverless && hasAuthAtInit ? 60_000 : 20_000)
    );
    // Virtually uncapped so global snapshots show ALL airborne aircraft worldwide
    this.maxFlights = Number(options.maxFlights || process.env.MAX_FLIGHTS || 25000);

    // Single-shot global snapshot caches
    this.cachedOpenSky = [];
    this.lastOpenSkyFetchMs = 0;
    this.lastOpenSkySuccessMs = 0;
    this.lastOpenSkyRedisLoadMs = 0;
    this.openSkyBackoffUntilMs = 0;
    this.openSkyTimeoutCount = 0;
    this.lastOpenSkyError = null;
    this.inFlightOpenSky = null;
    this.oauthToken = null;
    this.oauthExpiresAt = 0;

    this.cachedFlyItaly = [];
    this.lastFlyItalyFetchMs = 0;
    this.lastFlyItalySuccessMs = 0;

    // 155-cell seamless global grid aggregator + 22 oceanic satellite/HFDL corridors + global fleet-type sweeps
    this.hubFlights = new Map(); // icao24 -> { flight, fetchedAt }
    this.scannedCells = new Set();
    this.scannedOceanicCorridors = new Set();
    this.activeHubCoverage = new Map(); // cellId -> { lat, lon, count, updatedAt, radiusKm? }
    this.hubCursor = 0;
    this.oceanicCursor = 0;
    this.oceanicHarvestTick = 0;
    this.fleetTypeCursor = 0;
    this.lastFleetSweepFullMs = 0;
    this.fleetGroupsCompletedInCycle = 0;
    this.lastLaddPiaMs = 0;
    this.openSkyIngestedCount = 0;
    this.lastOpenSkyIngestAt = null;
    this.feederRelayIngestedCount = 0;
    this.lastFeederRelayAt = null;
    this.lastFeederRelaySource = null;
    this.priorityQueue = [];
    this.harvesterTimer = null;
    this.harvesterBusy = false;
    this.inFlightBoot = null;
    this.lastClientActivityMs = Date.now();
    this.lastFocusQuery = { lat: null, lon: null, at: 0 };
    this.viewportScans = new Map(); // "latBucket:lonBucket" -> timestampMs
    this.lastViewportFetchMs = 0;
    this.inFlightViewport = null;

    // Strict global upstream rate guard (<= 1 req / 1.6s on adsb.fi, <= 1 req / 2.6s on adsb.lol cloud NAT IPs)
    this.minProviderIntervalMs = Number(options.minProviderIntervalMs || 1600);
    this.minAdsbLolIntervalMs = Number(
      options.minAdsbLolIntervalMs ?? (options.minProviderIntervalMs ? this.minProviderIntervalMs : 2600)
    );
    this.viewportCooldownMs = Number(options.viewportCooldownMs ?? (this.minProviderIntervalMs >= 100 ? 4000 : 0));
    this.lastAdsbFiCallMs = 0;
    this.lastAdsbLolCallMs = 0;
    this.adsbFiBackoffUntilMs = 0;
    this.adsbLolBackoffUntilMs = 0;

    // Free AvioADSB oceanic datalink harvester (ADS-C + HFDL/SATCOM; <=90 req/day anonymous, 3m with free contributor key)
    this.enableAvioAdsb = Boolean(options.enableAvioAdsb ?? (this.minProviderIntervalMs >= 100));
    this.avioAdsbIntervalMs = Number(options.avioAdsbIntervalMs ?? (this.avioAdsbKey ? 180_000 : 960_000));
    this.lastAvioAdsbMs = 0;
    this.avioAdsbBackoffUntilMs = 0;
    this.avioAdsbCycle = 0;
    this.lastAvioAdsbCount = 0;

    this.upstreamCallCounts = {
      opensky: 0,
      flyitaly: 0,
      adsbfi: 0,
      adsblol: 0,
      avioadsb: 0,
      feederSnapshot: 0,
      singleIcao: 0,
      special: 0,
      fleetTypes: 0,
      laddPia: 0
    };

    // Selected-aircraft high-frequency live tracker (5s per-ICAO cache + in-flight dedup + global upstream budget)
    this.singleAircraftCache = new Map(); // icao24 -> { at, flight }
    this.singleAircraftInFlight = new Map(); // icao24 -> Promise
    this.singleIcaoMinIntervalMs = Number(options.singleIcaoMinIntervalMs ?? (this.minProviderIntervalMs >= 100 ? 1500 : 0));
    this.lastSingleIcaoUpstreamMs = 0;
    this.singleIcaoThrottledCount = 0;

    // Global special feeds (adsb.lol /v2/mil & /v2/sqk/7700,7600,7500)
    this.specialFeedTimer = null;
    this.specialFeedBusy = false;
    this.specialFeedCycle = 0;
    this.specialFeeds = { milCount: 0, emergencyCount: 0, lastAt: null };

    // Cold-boot warm-start persistence (Upstash Redis + optional local file) + fresh pure-live retention (15m serverless overlap for 10m cron)
    this.hubRetentionMs = Number(options.hubRetentionMs || (this.serverless ? 900_000 : 320_000));
    this.oceanicRetentionMs = Number(options.oceanicRetentionMs || 30 * 60_000);
    this.warmStartMaxAgeMs = Number(options.warmStartMaxAgeMs || (this.serverless ? 900_000 : 300_000));
    this.warmStartRedisTtlSec = Number(options.warmStartRedisTtlSec || (this.serverless ? 14_400 : 300));
    this.upstashUrl = options.upstashUrl ?? process.env.UPSTASH_REDIS_REST_URL ?? '';
    this.upstashToken = options.upstashToken ?? process.env.UPSTASH_REDIS_REST_TOKEN ?? '';
    this.warmStartFile = this.serverless
      ? (options.warmStartFile ?? null)
      : (options.warmStartFile ?? process.env.LIVE_WARMSTART_FILE ?? null);
    this.warmPersistTimer = null;
    this.warmRestoredCount = 0;
    this.needsImmediateRefresh = false;
    this.lastWarmPersistAt = null;
    this.lastServerlessHarvestMs = 0;
    this.inFlightServerlessBatch = null;
    this.lastSpecialFeedMs = 0;
    this.instanceId = Math.random().toString(36).slice(2, 10);
    this.harvestLeaseTtlSec = Number(options.harvestLeaseTtlSec || 20);
    this.lastFollowerRedisSyncMs = 0;
    this.distributedLeaseStats = { acquired: 0, skipped: 0, followerSyncs: 0 };

    this.diagnostics = {
      opensky: { status: 'idle', count: 0, error: null, at: null },
      flyitaly: { status: 'idle', count: 0, error: null, at: null },
      adsbfi: { status: 'idle', count: 0, error: null, at: null },
      adsblol: { status: 'idle', count: 0, error: null, at: null },
      avioadsb: { status: 'idle', count: 0, error: null, at: null }
    };
  }

  /**
   * Restore recent warm-start live snapshot and start global 103-cell + special military/emergency feeds.
   */
  startWarmup() {
    this.lastClientActivityMs = Date.now();
    this.loadWarmStartState().catch(() => {});
    this._ensureHubHarvesterRunning();
    this._ensureSpecialFeedRunning();
    this._ensureWarmPersistRunning();
  }

  stop() {
    if (this.harvesterTimer) {
      clearInterval(this.harvesterTimer);
      this.harvesterTimer = null;
    }
    if (this.specialFeedTimer) {
      clearInterval(this.specialFeedTimer);
      this.specialFeedTimer = null;
    }
    if (this.warmPersistTimer) {
      clearInterval(this.warmPersistTimer);
      this.warmPersistTimer = null;
    }
  }

  async getAuthHeaders() {
    if (this.clientId && this.clientSecret) {
      if (!this.oauthToken || Date.now() >= this.oauthExpiresAt - 30000) {
        const body = new URLSearchParams({
          grant_type: 'client_credentials',
          client_id: this.clientId,
          client_secret: this.clientSecret
        });
        const tokenRes = await fetch(OPENSKY_OAUTH_URL, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': USER_AGENT },
          body,
          signal: AbortSignal.timeout(4500)
        });
        if (!tokenRes.ok) {
          throw new Error(`OpenSky OAuth failed (HTTP ${tokenRes.status})`);
        }
        const tokenData = await tokenRes.json();
        this.oauthToken = tokenData.access_token;
        this.oauthExpiresAt = Date.now() + (tokenData.expires_in || 1800) * 1000;
      }
      return { Authorization: `Bearer ${this.oauthToken}` };
    }

    if (this.username && this.password) {
      const encoded = Buffer.from(`${this.username}:${this.password}`).toString('base64');
      return { Authorization: `Basic ${encoded}` };
    }

    return {};
  }

  async fetchFlyItalyGlobal() {
    if (!this.flyItalyKey || !this.flyItalyGlobal) {
      return { ok: false, source: 'flyitaly', flights: [] };
    }
    const now = Date.now();
    if (this.cachedFlyItaly.length > 0 && now - this.lastFlyItalyFetchMs < 15_000) {
      return {
        ok: true,
        source: 'flyitaly',
        updatedAt: this.lastFlyItalySuccessMs,
        totalRaw: this.cachedFlyItaly.length,
        flights: this.cachedFlyItaly
      };
    }

    this.lastFlyItalyFetchMs = now;
    try {
      const res = await fetch(FLYITALY_GLOBAL_URL, {
        headers: {
          Accept: 'application/json',
          'X-Api-Key': this.flyItalyKey,
          'User-Agent': USER_AGENT
        },
        signal: AbortSignal.timeout(10_000)
      });
      if (!res.ok) {
        const msg = `FlyItalyADSB HTTP ${res.status}`;
        this.diagnostics.flyitaly = { status: `HTTP ${res.status}`, count: 0, error: msg, at: new Date().toISOString() };
        return { ok: false, source: 'flyitaly', error: msg, flights: [] };
      }
      const data = await res.json();
      const list = Array.isArray(data?.ac) ? data.ac : (Array.isArray(data?.aircraft) ? data.aircraft : []);
      const nowSec = Math.floor(Date.now() / 1000);
      const flights = [];
      for (const ac of list) {
        const f = parseAdsbFiAircraft(ac, nowSec, 'flyitaly');
        if (f && !f.onGround) flights.push(f);
      }
      this.cachedFlyItaly = this.sampleEvenly(flights, this.maxFlights);
      this.lastFlyItalySuccessMs = Date.now();
      this.diagnostics.flyitaly = { status: 'HTTP 200', count: flights.length, error: null, at: new Date().toISOString() };
      return {
        ok: true,
        source: 'flyitaly',
        updatedAt: this.lastFlyItalySuccessMs,
        totalRaw: flights.length,
        flights: this.cachedFlyItaly
      };
    } catch (err) {
      const msg = err?.message || 'FlyItalyADSB 연결 실패';
      this.diagnostics.flyitaly = { status: 'ERROR', count: 0, error: msg, at: new Date().toISOString() };
      return { ok: false, source: 'flyitaly', error: msg, flights: [] };
    }
  }

  _adsbLolHeaders() {
    const headers = { Accept: 'application/json', 'User-Agent': USER_AGENT };
    if (this.adsbLolApiKey) headers['x-api-key'] = this.adsbLolApiKey;
    return headers;
  }

  hasFeederGlobalSnapshot() {
    return Boolean(
      this.adsbLolSnapshotUrl ||
      this.adsbFiSnapshotUrl ||
      (this.avioAdsbKey && this.avioAdsbGlobal)
    );
  }

  /**
   * Plug-and-play single-call whole-world snapshot adapter for free feeder/contributor feeds:
   * - adsb.lol feeder re-api (?all_with_pos)
   * - adsb.fi feeder /api/v2/snapshot
   * - AvioADSB contributor /v1/aircraft
   * Strictly enforces >=32s spacing (feeder snapshots allow 1 req / 30s) and marks all 155 hubs scanned.
   */
  async fetchFeederGlobalSnapshot() {
    if (!this.hasFeederGlobalSnapshot()) {
      return { ok: false, skipped: true, source: 'adsb-global', flights: [] };
    }
    const now = Date.now();
    if (this.hubFlights.size > 0 && this.lastFeederSnapshotMs > 0 &&
      now - this.lastFeederSnapshotMs < this.feederSnapshotIntervalMs) {
      return {
        ok: true,
        cached: true,
        source: 'adsb-global',
        updatedAt: this.lastFeederSnapshotMs,
        totalRaw: this.hubFlights.size,
        scanProgress: { completed: GLOBAL_LIVE_HUBS.length, total: GLOBAL_LIVE_HUBS.length },
        flights: this._getHubSnapshot()
      };
    }

    const candidates = [];
    if (this.adsbLolSnapshotUrl) {
      candidates.push({ source: 'adsblol', url: this.adsbLolSnapshotUrl, headers: this._adsbLolHeaders() });
    }
    if (this.adsbFiSnapshotUrl) {
      candidates.push({ source: 'adsbfi', url: this.adsbFiSnapshotUrl, headers: { Accept: 'application/json', 'User-Agent': USER_AGENT } });
    }
    if (this.avioAdsbKey && this.avioAdsbGlobal) {
      candidates.push({
        source: 'avioadsb',
        url: `${AVIOADSB_BASE_URL}/aircraft`,
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT, 'X-API-Key': this.avioAdsbKey }
      });
    }

    let lastErr = 'Feeder global snapshot unavailable';
    for (const cand of candidates) {
      this.upstreamCallCounts.feederSnapshot++;
      try {
        const res = await fetch(cand.url, {
          headers: cand.headers,
          signal: AbortSignal.timeout(12_000)
        });
        if (!res.ok) {
          lastErr = `${cand.source} snapshot HTTP ${res.status}`;
          continue;
        }
        const data = await res.json();
        const list = Array.isArray(data?.ac) ? data.ac : (Array.isArray(data?.aircraft) ? data.aircraft : []);
        const nowSec = Math.floor(Date.now() / 1000);
        const flights = [];
        for (let i = 0; i < list.length; i++) {
          const f = parseAdsbFiAircraft(list[i], nowSec, cand.source);
          if (f && !f.onGround) flights.push(f);
        }
        if (flights.length > 0) {
          this.lastFeederSnapshotMs = Date.now();
          this._mergeIntoHubCache(flights);
          for (let i = 0; i < GLOBAL_LIVE_HUBS.length; i++) {
            this.scannedCells.add(GLOBAL_LIVE_HUBS[i].id);
          }
          if (this.diagnostics[cand.source]) {
            this.diagnostics[cand.source] = {
              status: 'SNAPSHOT 200',
              count: flights.length,
              error: null,
              at: new Date().toISOString()
            };
          }
          return {
            ok: true,
            cached: false,
            source: 'adsb-global',
            provider: cand.source,
            updatedAt: this.lastFeederSnapshotMs,
            totalRaw: this.hubFlights.size,
            scanProgress: { completed: GLOBAL_LIVE_HUBS.length, total: GLOBAL_LIVE_HUBS.length },
            flights: this._getHubSnapshot()
          };
        }
      } catch (err) {
        lastErr = err?.message || `${cand.source} snapshot error`;
      }
    }
    return { ok: false, source: 'adsb-global', error: lastErr, flights: [] };
  }

  _enrichFromHubCache(flight) {
    if (!flight || !flight.icao24) return flight;
    const cached = this.hubFlights.get(flight.icao24)?.flight;
    if (!cached) return flight;
    const out = { ...flight };
    if (out.aircraftType === 'ADS-B' && cached.aircraftType && cached.aircraftType !== 'ADS-B') {
      out.aircraftType = cached.aircraftType;
      out.aircraftLabel = cached.aircraftLabel || out.aircraftLabel;
    }
    if ((!out.registration || out.registration === out.icao24.toUpperCase()) && cached.registration) {
      out.registration = cached.registration;
    }
    if (!out.category && cached.category) out.category = cached.category;
    if (!out.year && cached.year) out.year = cached.year;
    if (!out.iataFlight && cached.iataFlight) out.iataFlight = cached.iataFlight;
    if (!out.airlineName && cached.airlineName) out.airlineName = cached.airlineName;
    if (!out.isMilitary && cached.isMilitary) out.isMilitary = true;
    return out;
  }

  exportCompactOpenSkyPayload(flights = this.cachedOpenSky, updatedAt = this.lastOpenSkySuccessMs) {
    if (!Array.isArray(flights) || flights.length === 0) return null;
    const toRows = (list) => list.map((f) => [
      f.icao24,
      f.callsign === f.icao24.toUpperCase() ? '' : f.callsign,
      f.originCountry || '',
      Number(Number(f.lat).toFixed(3)),
      Number(Number(f.lon).toFixed(3)),
      Math.round(f.altitudeM || 0),
      Math.round(f.speedMs || 0),
      Math.round(f.heading || 0),
      Number(Number(f.verticalRateMs || 0).toFixed(1)),
      f.squawk && f.squawk !== '----' ? f.squawk : '',
      Math.round(f.lastContact || updatedAt / 1000)
    ]);

    let subset = flights.length > 9000 ? this.sampleEvenly(flights, 9000) : flights;
    let serialized = JSON.stringify({ updatedAt, rows: toRows(subset) });
    // Stay safely below Upstash Redis 1 MB request body limit
    if (serialized.length > 850_000) {
      const target = Math.max(1000, Math.floor((subset.length * 800_000) / serialized.length));
      subset = this.sampleEvenly(subset, target);
      serialized = JSON.stringify({ updatedAt, rows: toRows(subset) });
    }
    return { updatedAt, count: subset.length, serialized };
  }

  importCompactOpenSkyPayload(data, nowMs = Date.now()) {
    if (!data || !Array.isArray(data.rows) || typeof data.updatedAt !== 'number') return null;
    const ageMs = nowMs - data.updatedAt;
    if (ageMs < 0 || ageMs > 180_000) return null;
    const flights = [];
    for (let i = 0; i < data.rows.length; i++) {
      const row = data.rows[i];
      if (!Array.isArray(row) || row.length < 11) continue;
      const icao24 = String(row[0] || '').trim().toLowerCase();
      if (!icao24) continue;
      const lat = Number(row[3]);
      const lon = Number(row[4]);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      const callsign = String(row[1] || '').trim() || icao24.toUpperCase();
      const originCountryRaw = String(row[2] || '');
      const altitudeM = Math.max(0, Math.round(Number(row[5]) || 0));
      const altitudeFt = Math.round(altitudeM * 3.28084);
      const speedMs = Math.max(0, Math.round(Number(row[6]) || 0));
      const speedKts = Math.round(speedMs * 1.94384);
      const speedKmh = Math.round(speedMs * 3.6);
      const heading = ((Number(row[7]) || 0) % 360 + 360) % 360;
      const verticalRateMs = Number(row[8]) || 0;
      const verticalRateFpm = Math.round(verticalRateMs * 196.85);
      const squawk = row[9] ? String(row[9]) : '----';
      const lastContact = Number(row[10]) || Math.floor(data.updatedAt / 1000);
      const country = resolveAircraftCountry(icao24, '', originCountryRaw);
      const csInfo = decodeCallsign(callsign);

      flights.push(this._enrichFromHubCache({
        icao24,
        callsign,
        iataFlight: csInfo?.iataFlight || null,
        airlineName: csInfo?.airlineKo || csInfo?.airlineEn || null,
        originCountry: country.nameKo,
        countryFlag: country.flag,
        countryIso: country.iso,
        aircraftType: 'ADS-B',
        aircraftLabel: 'Live Transponder',
        registration: icao24.toUpperCase(),
        squawk,
        lat,
        lon,
        altitudeM,
        altitudeFt,
        altGeomFt: null,
        speedMs,
        speedKts,
        speedKmh,
        heading,
        verticalRateMs,
        verticalRateFpm,
        onGround: false,
        positionSource: 'ADS-B',
        category: null,
        mach: null,
        ias: null,
        tas: null,
        navAltFt: null,
        navQnh: null,
        oat: null,
        windDir: null,
        windSpeedKts: null,
        emergency: null,
        year: null,
        rssi: null,
        messages: null,
        source: 'opensky',
        lastContact
      }));
    }
    if (flights.length === 0) return null;
    this.cachedOpenSky = flights;
    this.lastOpenSkySuccessMs = data.updatedAt;
    this.lastOpenSkyFetchMs = data.updatedAt;
    this.lastOpenSkyError = null;
    this.diagnostics.opensky = { status: 'REDIS HIT', count: flights.length, error: null, at: new Date().toISOString() };
    return { updatedAt: data.updatedAt, flights };
  }

  async loadOpenSkyFromRedis() {
    if (!this.upstashUrl || !this.upstashToken) return null;
    this.lastOpenSkyRedisLoadMs = Date.now();
    try {
      const res = await fetch(`${this.upstashUrl.replace(/\/$/, '')}/get/${encodeURIComponent(UPSTASH_OPENSKY_KEY)}`, {
        headers: { Authorization: `Bearer ${this.upstashToken}` },
        signal: AbortSignal.timeout(4000)
      });
      if (!res.ok) return null;
      const json = await res.json();
      if (typeof json?.result === 'string' && json.result.length > 2) {
        return this.importCompactOpenSkyPayload(JSON.parse(json.result));
      }
    } catch {
      // Non-fatal
    }
    return null;
  }

  async saveOpenSkyToRedis(flights = this.cachedOpenSky, updatedAt = this.lastOpenSkySuccessMs) {
    if (!this.upstashUrl || !this.upstashToken) return false;
    const packed = this.exportCompactOpenSkyPayload(flights, updatedAt);
    if (!packed) return false;
    try {
      const res = await fetch(this.upstashUrl.replace(/\/$/, ''), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.upstashToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(['SET', UPSTASH_OPENSKY_KEY, packed.serialized, 'EX', 180]),
        signal: AbortSignal.timeout(5000)
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async fetchOpenSky({ scheduleBackground = null } = {}) {
    const now = Date.now();
    if (this.cachedOpenSky.length > 0 && now - this.lastOpenSkyFetchMs < this.pollIntervalMs) {
      return {
        ok: true,
        source: 'opensky',
        cached: true,
        updatedAt: this.lastOpenSkySuccessMs,
        flights: this.cachedOpenSky
      };
    }

    // In serverless deployments with Upstash, share one global OpenSky snapshot across all warm instances
    if (this.serverless && this.upstashUrl && this.upstashToken &&
      now - this.lastOpenSkySuccessMs >= this.pollIntervalMs &&
      now - this.lastOpenSkyRedisLoadMs >= 15_000) {
      const redisHit = await this.loadOpenSkyFromRedis();
      if (redisHit && Date.now() - redisHit.updatedAt < this.pollIntervalMs) {
        return {
          ok: true,
          source: 'opensky',
          cached: true,
          updatedAt: redisHit.updatedAt,
          flights: redisHit.flights
        };
      }
    }

    if (now < this.openSkyBackoffUntilMs) {
      const waitSec = Math.ceil((this.openSkyBackoffUntilMs - now) / 1000);
      return {
        ok: false,
        source: 'opensky',
        error: `${this.lastOpenSkyError || 'OpenSky 요청 제한'} (${waitSec}초 후 재시도)`,
        flights: []
      };
    }

    if (this.inFlightOpenSky) return this.inFlightOpenSky;
    this.inFlightOpenSky = this._doFetchOpenSky({ scheduleBackground }).finally(() => {
      this.inFlightOpenSky = null;
    });
    return this.inFlightOpenSky;
  }

  async _doFetchOpenSky({ scheduleBackground = null } = {}) {
    this.lastOpenSkyFetchMs = Date.now();
    this.upstreamCallCounts.opensky++;
    try {
      const headers = {
        Accept: 'application/json',
        'User-Agent': USER_AGENT,
        ...(await this.getAuthHeaders())
      };

      const res = await fetch(OPENSKY_STATES_URL, {
        headers,
        signal: AbortSignal.timeout(this.serverless ? 4500 : 8500)
      });

      if (!res.ok) {
        const msg = res.status === 429
          ? 'OpenSky 요청 한도 초과 (HTTP 429)'
          : `OpenSky 응답 오류 (HTTP ${res.status})`;
        this.lastOpenSkyError = msg;
        const backoffMs = res.status === 429
          ? 900_000
          : (res.status === 403 ? 120_000 : 45_000);
        this.openSkyBackoffUntilMs = Date.now() + backoffMs;
        this.diagnostics.opensky = { status: `HTTP ${res.status}`, count: 0, error: msg, at: new Date().toISOString() };
        return { ok: false, source: 'opensky', error: msg, flights: [] };
      }

      const data = await res.json();
      const rawStates = Array.isArray(data?.states) ? data.states : [];
      const nowSec = Math.floor(Date.now() / 1000);

      const parsed = [];
      for (const vec of rawStates) {
        const flight = parseOpenSkyStateVector(vec, nowSec);
        if (flight && !flight.onGround) {
          parsed.push(this._enrichFromHubCache(flight));
        }
      }

      const sampled = this.sampleEvenly(parsed, this.maxFlights);
      this.cachedOpenSky = sampled;
      this.lastOpenSkySuccessMs = Date.now();
      this.lastOpenSkyError = null;
      this.openSkyBackoffUntilMs = 0;
      this.openSkyTimeoutCount = 0;
      this.diagnostics.opensky = { status: 'HTTP 200', count: parsed.length, error: null, at: new Date().toISOString() };

      if (this.upstashUrl && this.upstashToken) {
        if (typeof scheduleBackground === 'function') {
          scheduleBackground(() => this.saveOpenSkyToRedis(sampled, this.lastOpenSkySuccessMs));
        } else {
          await this.saveOpenSkyToRedis(sampled, this.lastOpenSkySuccessMs);
        }
      }

      return {
        ok: true,
        source: 'opensky',
        cached: false,
        totalRaw: parsed.length,
        updatedAt: this.lastOpenSkySuccessMs,
        flights: sampled
      };
    } catch (err) {
      const msg = err?.name === 'TimeoutError' || err?.name === 'AbortError'
        ? 'OpenSky 응답 시간 초과'
        : (err?.message || 'OpenSky Network에 연결할 수 없습니다');
      this.lastOpenSkyError = msg;
      this.openSkyTimeoutCount += 1;
      const backoffMs = this.openSkyTimeoutCount >= 3
        ? 1_800_000
        : (this.openSkyTimeoutCount >= 2 ? 900_000 : 300_000);
      this.openSkyBackoffUntilMs = Date.now() + backoffMs;
      this.diagnostics.opensky = { status: 'ERROR', count: 0, error: msg, at: new Date().toISOString() };
      return { ok: false, source: 'opensky', error: msg, flights: [] };
    }
  }

  _computeBackoffMs(res, defaultMs = 60_000) {
    const raw = res?.headers?.get?.('retry-after');
    const sec = Number(raw);
    if (Number.isFinite(sec) && sec > 0) {
      return Math.max(30_000, Math.min(300_000, Math.round(sec * 1000)));
    }
    return defaultMs;
  }

  async fetchAdsbFi(lat = 37.46, lon = 126.44, distNm = 250) {
    const now = Date.now();
    if (now < this.adsbFiBackoffUntilMs) {
      return { ok: false, skipped: true, source: 'adsbfi', error: 'adsb.fi 429 백오프 대기 중', flights: [] };
    }
    if (now - this.lastAdsbFiCallMs < this.minProviderIntervalMs) {
      return { ok: false, skipped: true, source: 'adsbfi', error: 'adsb.fi 전역 속도 제한', flights: [] };
    }
    this.lastAdsbFiCallMs = now;
    this.upstreamCallCounts.adsbfi++;

    try {
      const clampedDist = Math.max(10, Math.min(250, Math.round(distNm)));
      const url = `${ADSBFI_BASE_URL}/lat/${Number(lat).toFixed(3)}/lon/${Number(lon).toFixed(3)}/dist/${clampedDist}`;
      const res = await fetch(url, {
        headers: { Accept: 'application/json', 'User-Agent': USER_AGENT },
        signal: AbortSignal.timeout(7000)
      });

      if (!res.ok) {
        const msg = `adsb.fi HTTP ${res.status}`;
        if (res.status === 429 || res.status === 403) {
          this.adsbFiBackoffUntilMs = Date.now() + this._computeBackoffMs(res, 60_000);
        }
        this.diagnostics.adsbfi = { status: `HTTP ${res.status}`, count: 0, error: msg, at: new Date().toISOString() };
        return { ok: false, source: 'adsbfi', error: msg, flights: [] };
      }

      const data = await res.json();
      const list = Array.isArray(data?.aircraft) ? data.aircraft : (Array.isArray(data?.ac) ? data.ac : []);
      const nowSec = Math.floor(Date.now() / 1000);
      const flights = [];
      for (const ac of list) {
        const f = parseAdsbFiAircraft(ac, nowSec, 'adsbfi');
        if (f && !f.onGround) flights.push(f);
      }

      this.diagnostics.adsbfi = { status: 'HTTP 200', count: flights.length, error: null, at: new Date().toISOString() };
      return { ok: true, source: 'adsbfi', updatedAt: Date.now(), totalRaw: flights.length, flights };
    } catch (err) {
      const msg = err?.message || 'adsb.fi 연결 실패';
      this.diagnostics.adsbfi = { status: 'ERROR', count: 0, error: msg, at: new Date().toISOString() };
      return { ok: false, source: 'adsbfi', error: msg, flights: [] };
    } finally {
      if (this.minProviderIntervalMs >= 100) {
        this.lastAdsbFiCallMs = Date.now();
      }
    }
  }

  async fetchAdsbLol(lat = 37.46, lon = 126.44, distNm = 250) {
    const now = Date.now();
    if (now < this.adsbLolBackoffUntilMs) {
      return { ok: false, skipped: true, source: 'adsblol', error: 'adsb.lol 429 백오프 대기 중', flights: [] };
    }
    if (now - this.lastAdsbLolCallMs < this.minAdsbLolIntervalMs) {
      return { ok: false, skipped: true, source: 'adsblol', error: 'adsb.lol 전역 속도 제한', flights: [] };
    }
    this.lastAdsbLolCallMs = now;
    this.upstreamCallCounts.adsblol++;

    try {
      const clampedDist = Math.max(10, Math.min(250, Math.round(distNm)));
      const url = `${ADSBLOL_BASE_URL}/point/${Number(lat).toFixed(3)}/${Number(lon).toFixed(3)}/${clampedDist}`;
      const res = await fetch(url, {
        headers: this._adsbLolHeaders(),
        signal: AbortSignal.timeout(7000)
      });

      if (!res.ok) {
        const msg = `adsb.lol HTTP ${res.status}`;
        if (res.status === 429 || res.status === 403) {
          this.adsbLolBackoffUntilMs = Date.now() + this._computeBackoffMs(res, 60_000);
        }
        this.diagnostics.adsblol = { status: `HTTP ${res.status}`, count: 0, error: msg, at: new Date().toISOString() };
        return { ok: false, source: 'adsblol', error: msg, flights: [] };
      }

      const data = await res.json();
      const list = Array.isArray(data?.ac) ? data.ac : (Array.isArray(data?.aircraft) ? data.aircraft : []);
      const nowSec = Math.floor(Date.now() / 1000);
      const flights = [];
      for (const ac of list) {
        const f = parseAdsbFiAircraft(ac, nowSec, 'adsblol');
        if (f && !f.onGround) flights.push(f);
      }

      this.diagnostics.adsblol = { status: 'HTTP 200', count: flights.length, error: null, at: new Date().toISOString() };
      return { ok: true, source: 'adsblol', updatedAt: Date.now(), totalRaw: flights.length, flights };
    } catch (err) {
      const msg = err?.message || 'adsb.lol 연결 실패';
      this.diagnostics.adsblol = { status: 'ERROR', count: 0, error: msg, at: new Date().toISOString() };
      return { ok: false, source: 'adsblol', error: msg, flights: [] };
    } finally {
      if (this.minProviderIntervalMs >= 100) {
        this.lastAdsbLolCallMs = Date.now();
      }
    }
  }

  _mergeIntoHubCache(flights, { oceanicCell = false } = {}) {
    const now = Date.now();
    const observed = [];
    for (let i = 0; i < flights.length; i++) {
      let f = flights[i];
      if (oceanicCell && !f.oceanicContact) {
        f = { ...f, oceanicContact: true };
      }
      this.hubFlights.set(f.icao24, { flight: f, fetchedAt: now });
      observed.push(f);
    }
    if (typeof this.onFlightsObserved === 'function' && observed.length > 0) {
      this.onFlightsObserved(observed, now);
    }
    for (const [key, entry] of this.hubFlights.entries()) {
      const ttlMs = entry.flight?.oceanicContact
        ? Math.max(this.hubRetentionMs, this.oceanicRetentionMs)
        : this.hubRetentionMs;
      if (now - entry.fetchedAt > ttlMs) {
        this.hubFlights.delete(key);
      }
    }
  }

  _getHubSnapshot() {
    const now = Date.now();
    const maxTerrestrialSec = this.hubRetentionMs / 1000;
    const maxOceanicSec = Math.max(maxTerrestrialSec, this.oceanicRetentionMs / 1000);
    const list = [];
    for (const entry of this.hubFlights.values()) {
      const ageSec = (now - entry.fetchedAt) / 1000;
      const f = entry.flight;
      if (!f) continue;
      const maxSec = f.oceanicContact ? maxOceanicSec : maxTerrestrialSec;
      if (ageSec <= maxSec) {
        list.push(f);
      }
    }
    return this.sampleEvenly(list, this.maxFlights);
  }

  getActiveCoverageHubs() {
    const now = Date.now();
    const out = [];
    for (const [id, entry] of this.activeHubCoverage.entries()) {
      if (entry.oceanicCorridor) continue;
      if (now - entry.updatedAt <= 30 * 60_000) {
        const hub = { id, lat: entry.lat, lon: entry.lon };
        if (typeof entry.radiusKm === 'number' && entry.radiusKm > 0) hub.radiusKm = entry.radiusKm;
        out.push(hub);
      }
    }
    return out;
  }

  _viewportBucketKey(lat, lon) {
    return `${Math.round(lat / 4)}:${Math.round(lon / 4)}`;
  }

  needsViewportFetch(lat, lon, nowMs = Date.now()) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return false;
    if (this.viewportCooldownMs > 0 && this.lastViewportFetchMs > 0 && nowMs - this.lastViewportFetchMs < this.viewportCooldownMs) {
      return false;
    }
    if (this.flyItalyKey && this.flyItalyGlobal && this.cachedFlyItaly.length > 0 &&
      nowMs - this.lastFlyItalySuccessMs < 90_000) {
      return false;
    }
    if (this.cachedOpenSky.length > 0 &&
      nowMs - this.lastOpenSkySuccessMs < Math.max(this.pollIntervalMs * 2, 120_000)) {
      return false;
    }

    const bucketKey = this._viewportBucketKey(lat, lon);
    const lastScanMs = this.viewportScans.get(bucketKey) || 0;
    if (nowMs - lastScanMs < 45_000) return false;

    const deg2rad = Math.PI / 180;
    const latRad = lat * deg2rad;
    for (const entry of this.activeHubCoverage.values()) {
      if (nowMs - entry.updatedAt > 180_000) continue;
      if (Math.abs(entry.lat - lat) > 5) continue;
      const dLat = (entry.lat - lat) * deg2rad;
      const dLon = (entry.lon - lon) * deg2rad;
      const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(latRad) * Math.cos(entry.lat * deg2rad) * Math.sin(dLon / 2) ** 2;
      const km = 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
      if (km <= 420) return false;
    }

    let freshNearby = 0;
    for (const entry of this.hubFlights.values()) {
      if (nowMs - entry.fetchedAt > 180_000) continue;
      const f = entry.flight;
      if (Math.abs(f.lat - lat) > 5) continue;
      const dLat = (f.lat - lat) * deg2rad;
      const dLon = (f.lon - lon) * deg2rad;
      const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(latRad) * Math.cos(f.lat * deg2rad) * Math.sin(dLon / 2) ** 2;
      const km = 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
      if (km <= 420 && ++freshNearby >= 3) return false;
    }
    return true;
  }

  async fetchViewportImmediate(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 0;
    if (this.inFlightViewport) return this.inFlightViewport;

    const now = Date.now();
    this.lastViewportFetchMs = now;
    const bucketKey = this._viewportBucketKey(lat, lon);

    this.inFlightViewport = (async () => {
      let resFi = { ok: false, skipped: true, flights: [] };
      let resLol = { ok: false, skipped: true, flights: [] };

      if (Date.now() >= (this.adsbFiBackoffUntilMs || 0)) {
        const waitFi = Math.max(0, this.minProviderIntervalMs - (Date.now() - this.lastAdsbFiCallMs));
        if (waitFi > 0 && waitFi <= this.minProviderIntervalMs + 100) await new Promise((r) => setTimeout(r, waitFi + 15));
        resFi = await this.fetchAdsbFi(lat, lon, 250);
      }

      if (!resFi.ok && Date.now() >= (this.adsbLolBackoffUntilMs || 0)) {
        const waitLol = Math.max(0, this.minAdsbLolIntervalMs - (Date.now() - this.lastAdsbLolCallMs));
        if (waitLol > 0 && waitLol <= this.minAdsbLolIntervalMs + 100) await new Promise((r) => setTimeout(r, waitLol + 15));
        resLol = await this.fetchAdsbLol(lat, lon, 250);
      }

      const stamp = Date.now();
      if (resFi.ok || resLol.ok) {
        this.viewportScans.set(bucketKey, stamp);
        if (this.viewportScans.size > 120) {
          const oldest = this.viewportScans.keys().next().value;
          if (oldest) this.viewportScans.delete(oldest);
        }
      }
      let merged = [];
      if (resFi.ok && resFi.flights.length > 0) merged = merged.concat(resFi.flights);
      if (resLol.ok && resLol.flights.length > 0) merged = merged.concat(resLol.flights);
      if (merged.length > 0) {
        this._mergeIntoHubCache(merged);
        if (merged.length >= 3) {
          this.activeHubCoverage.set(`VP:${bucketKey}`, {
            lat: Number(lat),
            lon: Number(lon),
            count: merged.length,
            updatedAt: stamp
          });
        }
      }
      return merged.length;
    })().finally(() => {
      this.inFlightViewport = null;
    });

    return this.inFlightViewport;
  }

  _filterNearbyCached(lat, lon, distNm = 250) {
    const maxKm = Math.max(10, Math.min(250, distNm)) * 1.852;
    const deg2rad = Math.PI / 180;
    const snap = this._getHubSnapshot();
    const out = [];
    for (let i = 0; i < snap.length; i++) {
      const f = snap[i];
      const dLat = (f.lat - lat) * deg2rad;
      const dLon = (f.lon - lon) * deg2rad;
      const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(lat * deg2rad) * Math.cos(f.lat * deg2rad) * Math.sin(dLon / 2) ** 2;
      const km = 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
      if (km <= maxKm) out.push(f);
    }
    return out;
  }

  touchActivity() {
    this.lastClientActivityMs = Date.now();
    this._ensureHubHarvesterRunning();
  }

  _ensureHubHarvesterRunning() {
    if (this.serverless || this.harvesterTimer) return;
    // Dual-provider parallel sweep across 155 global hubs + 22 oceanic corridors:
    // Strictly respects provider intervals when active, and throttles in 24/7 idle-cruise
    // so live transponder caches stay warm even between visitors.
    let idleSkipToggle = false;
    this.harvesterTimer = setInterval(async () => {
      const idle = Date.now() - this.lastClientActivityMs > 180_000 && this.scannedCells.size >= GLOBAL_LIVE_HUBS.length;
      if (idle) {
        idleSkipToggle = !idleSkipToggle;
        if (idleSkipToggle) return; // Half-speed gentle 24/7 live ADS-B harvesting
      }
      if (this.harvesterBusy) return;
      this.harvesterBusy = true;
      try {
        await this._harvestOnePair();
      } finally {
        this.harvesterBusy = false;
      }
    }, 1450);
    if (typeof this.harvesterTimer.unref === 'function') {
      this.harvesterTimer.unref();
    }
  }

  _nextScheduledHarvestCell() {
    if (OCEANIC_CORRIDOR_HUBS.length > 0 && (++this.oceanicHarvestTick % 6 === 0)) {
      const cell = OCEANIC_CORRIDOR_HUBS[this.oceanicCursor % OCEANIC_CORRIDOR_HUBS.length];
      this.oceanicCursor = (this.oceanicCursor + 1) % OCEANIC_CORRIDOR_HUBS.length;
      return cell;
    }
    const cell = GLOBAL_LIVE_HUBS[this.hubCursor % GLOBAL_LIVE_HUBS.length];
    this.hubCursor = (this.hubCursor + 1) % GLOBAL_LIVE_HUBS.length;
    return cell;
  }

  _resolveColdBootFocusCell(lat, lon) {
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;
    const deg2rad = Math.PI / 180;
    const latRad = lat * deg2rad;
    let nearest = null;
    let minKm = Infinity;
    for (let i = 0; i < GLOBAL_LIVE_HUBS.length; i++) {
      const h = GLOBAL_LIVE_HUBS[i];
      if (h.gateway) continue;
      const dLat = (h.lat - lat) * deg2rad;
      const dLon = (h.lon - lon) * deg2rad;
      const a = Math.sin(dLat / 2) ** 2 +
        Math.cos(latRad) * Math.cos(h.lat * deg2rad) * Math.sin(dLon / 2) ** 2;
      const km = 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(a)));
      if (km < minKm) {
        minKm = km;
        nearest = h;
      }
    }
    if (nearest && minKm <= 780) {
      return { ...nearest, _priority: true };
    }
    return { lat, lon, _priority: true };
  }

  async _harvestOnePair(focusCell = null) {
    if (this.minProviderIntervalMs >= 100) {
      const tCheck = Date.now();
      const waitFi = tCheck >= (this.adsbFiBackoffUntilMs || 0)
        ? Math.max(0, this.minProviderIntervalMs + 35 - (tCheck - this.lastAdsbFiCallMs))
        : 0;
      const symmetricLol = this.minAdsbLolIntervalMs <= this.minProviderIntervalMs + 100;
      const waitLol = symmetricLol && tCheck >= (this.adsbLolBackoffUntilMs || 0)
        ? Math.max(0, this.minAdsbLolIntervalMs + 35 - (tCheck - this.lastAdsbLolCallMs))
        : 0;
      const waitMax = Math.max(waitFi, waitLol);
      if (waitMax > 0 && waitMax <= Math.max(this.minProviderIntervalMs, this.minAdsbLolIntervalMs) + 200) {
        await new Promise((r) => setTimeout(r, waitMax));
      }
    }

    const nowStart = Date.now();
    const fiReady = nowStart >= (this.adsbFiBackoffUntilMs || 0);
    const lolReady = nowStart >= (this.adsbLolBackoffUntilMs || 0) &&
      (this.minAdsbLolIntervalMs <= this.minProviderIntervalMs + 100 ||
        this.lastAdsbLolCallMs === 0 ||
        nowStart - this.lastAdsbLolCallMs >= this.minAdsbLolIntervalMs);

    let cellA = null;
    if (fiReady) {
      cellA = focusCell
        ? focusCell
        : (this.priorityQueue.length > 0
          ? this.priorityQueue.shift()
          : this._nextScheduledHarvestCell());
    }

    let cellB = null;
    if (lolReady) {
      const usedFocusForB = !fiReady && Boolean(focusCell);
      cellB = usedFocusForB
        ? focusCell
        : (this.priorityQueue.length > 0
          ? this.priorityQueue.shift()
          : this._nextScheduledHarvestCell());
      if (focusCell && cellA?.id && cellB?.id && cellA.id === cellB.id) {
        cellB = this._nextScheduledHarvestCell();
      }
    }

    const [resFi, resLol] = await Promise.all([
      cellA ? this.fetchAdsbFi(cellA.lat, cellA.lon, 250) : Promise.resolve({ ok: false, skipped: true, flights: [] }),
      cellB ? this.fetchAdsbLol(cellB.lat, cellB.lon, 250) : Promise.resolve({ ok: false, skipped: true, flights: [] })
    ]);
    const now = Date.now();
    let harvested = 0;

    const recordCellResult = (cell, res) => {
      if (!cell) return;
      if (res.ok) {
        const isOceanicCell = Boolean(cell.oceanicCorridor || cell.gateway);
        this._mergeIntoHubCache(res.flights, { oceanicCell: isOceanicCell });
        harvested += res.flights.length;
        if (cell.id) {
          if (cell.oceanicCorridor) {
            this.scannedOceanicCorridors.add(cell.id);
          } else {
            this.scannedCells.add(cell.id);
            if (res.flights.length >= 3) {
              const cov = { lat: cell.lat, lon: cell.lon, count: res.flights.length, updatedAt: now };
              if (typeof cell.maskRadiusKm === 'number' && cell.maskRadiusKm > 0) cov.radiusKm = cell.maskRadiusKm;
              this.activeHubCoverage.set(cell.id, cov);
            }
          }
        }
      } else if (!res.skipped && cell.id && this.priorityQueue.length < 8) {
        if (!this.priorityQueue.some((c) => c.id === cell.id)) {
          this.priorityQueue.push({ ...cell, _priority: true });
        }
      }
    };

    recordCellResult(cellA, resFi);
    recordCellResult(cellB, resLol);
    return harvested;
  }

  async _harvestAdsbFiOnly(focusCell = null) {
    if (this.minProviderIntervalMs >= 100) {
      const tCheck = Date.now();
      const waitFi = tCheck >= (this.adsbFiBackoffUntilMs || 0)
        ? Math.max(0, this.minProviderIntervalMs + 35 - (tCheck - this.lastAdsbFiCallMs))
        : 0;
      if (waitFi > 0 && waitFi <= this.minProviderIntervalMs + 200) {
        await new Promise((r) => setTimeout(r, waitFi));
      }
    }
    const nowStart = Date.now();
    if (nowStart < (this.adsbFiBackoffUntilMs || 0)) return 0;

    const cellA = focusCell
      ? focusCell
      : (this.priorityQueue.length > 0
        ? this.priorityQueue.shift()
        : this._nextScheduledHarvestCell());
    if (!cellA) return 0;

    const resFi = await this.fetchAdsbFi(cellA.lat, cellA.lon, 250);
    const now = Date.now();
    if (resFi.ok) {
      const isOceanicCell = Boolean(cellA.oceanicCorridor || cellA.gateway);
      this._mergeIntoHubCache(resFi.flights, { oceanicCell: isOceanicCell });
      if (cellA.id) {
        if (cellA.oceanicCorridor) {
          this.scannedOceanicCorridors.add(cellA.id);
        } else {
          this.scannedCells.add(cellA.id);
          if (resFi.flights.length >= 3) {
            const cov = { lat: cellA.lat, lon: cellA.lon, count: resFi.flights.length, updatedAt: now };
            if (typeof cellA.maskRadiusKm === 'number' && cellA.maskRadiusKm > 0) cov.radiusKm = cellA.maskRadiusKm;
            this.activeHubCoverage.set(cellA.id, cov);
          }
        }
      }
      return resFi.flights.length;
    }
    if (!resFi.skipped && cellA.id && this.priorityQueue.length < 8) {
      if (!this.priorityQueue.some((c) => c.id === cellA.id)) {
        this.priorityQueue.push({ ...cellA, _priority: true });
      }
    }
    return 0;
  }

  async _fetchAdsbLolGlobalPath(pathSuffix, timeoutMs = 8000) {
    const now = Date.now();
    if (now < this.adsbLolBackoffUntilMs) {
      return { ok: false, skipped: true, source: 'adsblol', error: 'adsb.lol 429 백오프 대기 중', flights: [] };
    }
    if (now - this.lastAdsbLolCallMs < this.minAdsbLolIntervalMs) {
      return { ok: false, skipped: true, source: 'adsblol', error: 'adsb.lol 전역 속도 제한', flights: [] };
    }
    this.lastAdsbLolCallMs = now;
    this.upstreamCallCounts.adsblol++;

    try {
      const res = await fetch(`${ADSBLOL_BASE_URL}${pathSuffix}`, {
        headers: this._adsbLolHeaders(),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (!res.ok) {
        const msg = `adsb.lol HTTP ${res.status}`;
        if (res.status === 429 || res.status === 403) {
          this.adsbLolBackoffUntilMs = Date.now() + this._computeBackoffMs(res, 60_000);
        }
        this.diagnostics.adsblol = { status: `HTTP ${res.status}`, count: 0, error: msg, at: new Date().toISOString() };
        return { ok: false, source: 'adsblol', error: msg, flights: [] };
      }

      const data = await res.json();
      const list = Array.isArray(data?.ac) ? data.ac : (Array.isArray(data?.aircraft) ? data.aircraft : []);
      const nowSec = Math.floor(Date.now() / 1000);
      const flights = [];
      for (let i = 0; i < list.length; i++) {
        const f = parseAdsbFiAircraft(list[i], nowSec, 'adsblol');
        if (f && !f.onGround) flights.push(f);
      }

      this.diagnostics.adsblol = { status: 'HTTP 200', count: flights.length, error: null, at: new Date().toISOString() };
      return { ok: true, source: 'adsblol', updatedAt: Date.now(), totalRaw: flights.length, flights };
    } catch (err) {
      const msg = err?.message || 'adsb.lol 글로벌 조회 실패';
      this.diagnostics.adsblol = { status: 'ERROR', count: 0, error: msg, at: new Date().toISOString() };
      return { ok: false, source: 'adsblol', error: msg, flights: [] };
    } finally {
      if (this.minProviderIntervalMs >= 100) {
        this.lastAdsbLolCallMs = Date.now();
      }
    }
  }

  async fetchOneFleetTypeGroup() {
    if (GLOBAL_FLEET_TYPE_GROUPS.length === 0) return { ok: false, skipped: true, count: 0 };
    const idx = this.fleetTypeCursor % GLOBAL_FLEET_TYPE_GROUPS.length;
    const csv = GLOBAL_FLEET_TYPE_GROUPS[idx];
    const res = await this._fetchAdsbLolGlobalPath(`/type/${csv}`, 8500);
    if (res.ok) {
      this.fleetTypeCursor = (idx + 1) % GLOBAL_FLEET_TYPE_GROUPS.length;
      this.upstreamCallCounts.fleetTypes++;
      if (res.flights.length > 0) {
        this._mergeIntoHubCache(res.flights);
      }
      this.fleetGroupsCompletedInCycle++;
      if (this.fleetGroupsCompletedInCycle >= GLOBAL_FLEET_TYPE_GROUPS.length) {
        this.lastFleetSweepFullMs = Date.now();
        this.fleetGroupsCompletedInCycle = 0;
      }
      return { ok: true, groupIndex: idx, count: res.flights.length };
    }
    return { ok: false, skipped: Boolean(res.skipped), groupIndex: idx, count: 0, error: res.error };
  }

  async _fetchLaddAndPiaFeeds() {
    let total = 0;
    const cushionMs = this.minProviderIntervalMs >= 100 ? 35 : 0;
    for (const suffix of ['/ladd', '/pia']) {
      if (Date.now() < (this.adsbLolBackoffUntilMs || 0)) break;
      const waitMs = this.minAdsbLolIntervalMs + cushionMs - (Date.now() - this.lastAdsbLolCallMs);
      if (waitMs > 0 && waitMs <= this.minAdsbLolIntervalMs + 200) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      const res = await this._fetchAdsbLolGlobalPath(suffix, 7000);
      if (res.ok) {
        this.upstreamCallCounts.laddPia++;
        if (res.flights.length > 0) {
          this._mergeIntoHubCache(res.flights);
          total += res.flights.length;
        }
      }
    }
    this.lastLaddPiaMs = Date.now();
    return total;
  }

  async fetchGlobalFleetTypesBatch({ groups = 2, includeLaddPia = true } = {}) {
    const count = Math.max(1, Math.min(GLOBAL_FLEET_TYPE_GROUPS.length, Number(groups) || 1));
    const cushionMs = this.minProviderIntervalMs >= 100 ? 35 : 0;
    let totalHarvested = 0;
    let groupsCompleted = 0;

    for (let i = 0; i < count; i++) {
      if (Date.now() < (this.adsbLolBackoffUntilMs || 0)) break;
      const waitMs = this.minAdsbLolIntervalMs + cushionMs - (Date.now() - this.lastAdsbLolCallMs);
      if (waitMs > 0 && waitMs <= this.minAdsbLolIntervalMs + 200) {
        await new Promise((r) => setTimeout(r, waitMs));
      }
      const res = await this.fetchOneFleetTypeGroup();
      if (res.ok) {
        totalHarvested += res.count;
        groupsCompleted++;
      } else if (!res.skipped) {
        break;
      }
    }

    let laddPiaCount = 0;
    if (includeLaddPia && Date.now() - this.lastLaddPiaMs >= 90_000 && Date.now() >= (this.adsbLolBackoffUntilMs || 0)) {
      laddPiaCount = await this._fetchLaddAndPiaFeeds();
      totalHarvested += laddPiaCount;
    }

    return {
      ok: groupsCompleted > 0 || laddPiaCount > 0,
      groupsCompleted,
      laddPiaCount,
      totalHarvested,
      hubCount: this.hubFlights.size
    };
  }

  /**
   * Merge global OpenSky Network state vectors (or pre-parsed flights) into the shared hubFlights union.
   * Preserves rich adsb.fi/adsb.lol aircraft metadata while adding OpenSky-exclusive receivers worldwide.
   */
  ingestOpenSkyStates(rawStates, updatedAtMs = Date.now()) {
    if (!Array.isArray(rawStates) || rawStates.length === 0) {
      return { ingested: 0, totalHubFlights: this.hubFlights.size };
    }
    const stampMs = Number.isFinite(Number(updatedAtMs)) ? Number(updatedAtMs) : Date.now();
    const nowSec = Math.floor(stampMs / 1000);
    const observed = [];
    let ingested = 0;

    for (let i = 0; i < rawStates.length; i++) {
      const item = rawStates[i];
      const flight = Array.isArray(item)
        ? parseOpenSkyStateVector(item, nowSec)
        : (item && typeof item === 'object' && item.icao24 ? item : null);
      if (!flight || flight.onGround || !Number.isFinite(flight.lat) || !Number.isFinite(flight.lon)) {
        continue;
      }

      const existing = this.hubFlights.get(flight.icao24);
      if (existing && existing.flight) {
        const ef = existing.flight;
        const incomingNewer = (flight.lastContact || 0) > (ef.lastContact || 0) ||
          (stampMs - existing.fetchedAt > 25_000);
        if (incomingNewer) {
          const merged = {
            ...ef,
            lat: flight.lat,
            lon: flight.lon,
            altitudeM: flight.altitudeM,
            altitudeFt: flight.altitudeFt,
            speedMs: flight.speedMs,
            speedKts: flight.speedKts,
            speedKmh: flight.speedKmh,
            heading: flight.heading,
            verticalRateMs: flight.verticalRateMs,
            verticalRateFpm: flight.verticalRateFpm,
            lastContact: Math.max(ef.lastContact || 0, flight.lastContact || 0)
          };
          if ((!ef.callsign || ef.callsign === ef.icao24.toUpperCase()) && flight.callsign) {
            merged.callsign = flight.callsign;
          }
          if ((!ef.squawk || ef.squawk === '----') && flight.squawk && flight.squawk !== '----') {
            merged.squawk = flight.squawk;
          }
          this.hubFlights.set(flight.icao24, { flight: merged, fetchedAt: Math.max(existing.fetchedAt, stampMs) });
          observed.push(merged);
          ingested++;
        }
      } else {
        this.hubFlights.set(flight.icao24, { flight, fetchedAt: stampMs });
        observed.push(flight);
        ingested++;
      }
    }

    if (typeof this.onFlightsObserved === 'function' && observed.length > 0) {
      this.onFlightsObserved(observed, stampMs);
    }
    this.openSkyIngestedCount = ingested;
    this.lastOpenSkyIngestAt = new Date(stampMs).toISOString();
    return { ingested, totalHubFlights: this.hubFlights.size };
  }

  /**
   * Ingest a whole-world readsb/aircraft.json snapshot pushed by a feeder relay
   * (adsb.fi /v2/snapshot, adsb.lol re-api/?all_with_pos, AvioADSB /v1/aircraft, or local readsb).
   * Strictly genuine transponder coordinates — zero estimation or dead-reckoning.
   */
  ingestAdsbSnapshotAircraft(rawList, { source = 'adsbfi', updatedAtMs = Date.now(), markFullGlobal = true } = {}) {
    if (!Array.isArray(rawList) || rawList.length === 0) {
      return { ingested: 0, source, totalHubFlights: this.hubFlights.size };
    }
    const stampMs = Number.isFinite(Number(updatedAtMs)) ? Number(updatedAtMs) : Date.now();
    const nowSec = Math.floor(stampMs / 1000);
    const cleanSource = ['adsbfi', 'adsblol', 'avioadsb', 'flyitaly', 'adsb-global', 'adsb-local'].includes(source)
      ? source
      : 'adsb-global';
    const observed = [];
    let ingested = 0;

    for (let i = 0; i < rawList.length; i++) {
      const item = rawList[i];
      const isPreParsed = item && typeof item === 'object' && item.icao24 &&
        typeof item.lat === 'number' && typeof item.lon === 'number' && item.altitudeFt !== undefined;
      const flight = isPreParsed ? item : parseAdsbFiAircraft(item, nowSec, cleanSource);
      if (!flight || flight.onGround || !Number.isFinite(flight.lat) || !Number.isFinite(flight.lon)) {
        continue;
      }

      const existing = this.hubFlights.get(flight.icao24);
      if (existing && existing.flight) {
        const ef = existing.flight;
        const incomingFreshEnough = (flight.lastContact || 0) >= (ef.lastContact || 0) - 2 ||
          (stampMs - existing.fetchedAt > 15_000);
        if (!incomingFreshEnough) continue;
        const merged = {
          ...ef,
          ...flight,
          lastContact: Math.max(ef.lastContact || 0, flight.lastContact || 0)
        };
        if (flight.aircraftType === 'ADS-B' && ef.aircraftType && ef.aircraftType !== 'ADS-B') {
          merged.aircraftType = ef.aircraftType;
          merged.aircraftLabel = ef.aircraftLabel || merged.aircraftLabel;
        }
        if ((!flight.registration || flight.registration === flight.icao24.toUpperCase()) && ef.registration) {
          merged.registration = ef.registration;
        }
        if (!flight.category && ef.category) merged.category = ef.category;
        if (!flight.year && ef.year) merged.year = ef.year;
        if (!flight.iataFlight && ef.iataFlight) merged.iataFlight = ef.iataFlight;
        if (!flight.airlineName && ef.airlineName) merged.airlineName = ef.airlineName;
        if (!flight.isMilitary && ef.isMilitary) merged.isMilitary = true;
        this.hubFlights.set(flight.icao24, { flight: merged, fetchedAt: Math.max(existing.fetchedAt, stampMs) });
        observed.push(merged);
        ingested++;
      } else {
        this.hubFlights.set(flight.icao24, { flight, fetchedAt: stampMs });
        observed.push(flight);
        ingested++;
      }
    }

    const nowMs = Date.now();
    for (const [key, entry] of this.hubFlights.entries()) {
      const ttlMs = entry.flight?.oceanicContact
        ? Math.max(this.hubRetentionMs, this.oceanicRetentionMs)
        : this.hubRetentionMs;
      if (nowMs - entry.fetchedAt > ttlMs) {
        this.hubFlights.delete(key);
      }
    }

    if (markFullGlobal && ingested > 0) {
      for (let i = 0; i < GLOBAL_LIVE_HUBS.length; i++) {
        this.scannedCells.add(GLOBAL_LIVE_HUBS[i].id);
      }
    }
    if (typeof this.onFlightsObserved === 'function' && observed.length > 0) {
      this.onFlightsObserved(observed, stampMs);
    }
    this.feederRelayIngestedCount = ingested;
    this.lastFeederRelayAt = new Date(stampMs).toISOString();
    this.lastFeederRelaySource = cleanSource;
    return { ingested, source: cleanSource, totalHubFlights: this.hubFlights.size };
  }

  /**
   * Free real-time oceanic & long-range datalink harvester via AvioADSB (CC BY-NC 4.0).
   * Alternates /v1/adsc and /v1/acars?type=hfdl,satcom&limit=50 every 16m anonymous (<=90 req/day < 100/day limit)
   * or every 3m with a free contributor AVIOADSB_API_KEY. Strictly genuine FMS/datalink coordinates (zero estimation).
   */
  async fetchAvioAdsbDatalink({ force = false } = {}) {
    const now = Date.now();
    if (now < this.avioAdsbBackoffUntilMs) {
      return { ok: false, skipped: true, count: 0, mergedCount: 0, flights: [] };
    }
    if (!force && this.lastAvioAdsbMs > 0 && now - this.lastAvioAdsbMs < this.avioAdsbIntervalMs) {
      return { ok: false, skipped: true, count: 0, mergedCount: 0, flights: [] };
    }
    this.lastAvioAdsbMs = now;
    this.upstreamCallCounts.avioadsb++;

    const useAdsc = (this.avioAdsbCycle++ % 2) === 0;
    const url = useAdsc
      ? `${AVIOADSB_BASE_URL}/adsc`
      : `${AVIOADSB_BASE_URL}/acars?type=hfdl,satcom&limit=50`;
    const headers = { Accept: 'application/json', 'User-Agent': USER_AGENT };
    if (this.avioAdsbKey) headers['X-API-Key'] = this.avioAdsbKey;

    try {
      const res = await fetch(url, {
        headers,
        signal: AbortSignal.timeout(8000)
      });
      if (!res.ok) {
        const msg = `AvioADSB HTTP ${res.status}`;
        if (res.status === 429 || res.status === 403) {
          this.avioAdsbBackoffUntilMs = Date.now() + this._computeBackoffMs(res, 900_000);
        }
        this.diagnostics.avioadsb = { status: `HTTP ${res.status}`, count: 0, error: msg, at: new Date().toISOString() };
        return { ok: false, status: res.status, count: 0, mergedCount: 0, error: msg, flights: [] };
      }

      const data = await res.json();
      const callsignToIcao = new Map();
      for (const entry of this.hubFlights.values()) {
        const f = entry?.flight;
        if (f?.callsign && f?.icao24) {
          callsignToIcao.set(String(f.callsign).trim().toUpperCase(), f.icao24);
        }
      }

      const nowSec = Math.floor(Date.now() / 1000);
      const flights = parseAvioAdsbDatalinkPayload(data, nowSec, callsignToIcao);
      const nowMs = Date.now();
      const minFetchedAt = nowMs - this.oceanicRetentionMs + 60_000;
      const observed = [];
      let mergedCount = 0;

      for (let i = 0; i < flights.length; i++) {
        const f = flights[i];
        const existing = this.hubFlights.get(f.icao24);
        const ef = existing?.flight;
        if (!ef || (f.lastContact || 0) > (ef.lastContact || 0) + 5) {
          const mergedFlight = ef
            ? {
                ...ef,
                lat: f.lat,
                lon: f.lon,
                altitudeFt: f.altitudeFt || ef.altitudeFt || 0,
                altitudeM: f.altitudeFt ? f.altitudeM : (ef.altitudeM || 0),
                speedKts: f.speedKts || ef.speedKts || 0,
                speedMs: f.speedKts ? f.speedMs : (ef.speedMs || 0),
                speedKmh: f.speedKts ? f.speedKmh : (ef.speedKmh || 0),
                heading: f.heading || ef.heading || 0,
                verticalRateFpm: f.verticalRateFpm || 0,
                verticalRateMs: f.verticalRateMs || 0,
                positionSource: f.positionSource,
                oceanicContact: Boolean(f.oceanicContact || ef.oceanicContact),
                lastContact: f.lastContact,
                seenPosSec: f.seenPosSec,
                source: 'avioadsb',
                mach: f.mach ?? ef.mach ?? null,
                windSpeedKts: f.windSpeedKts ?? ef.windSpeedKts ?? null,
                windDir: f.windDir ?? ef.windDir ?? null,
                oat: f.oat ?? ef.oat ?? null
              }
            : f;
          if (ef && f.aircraftType && f.aircraftType !== 'ADS-B' && (!ef.aircraftType || ef.aircraftType === 'ADS-B')) {
            mergedFlight.aircraftType = f.aircraftType;
            mergedFlight.aircraftLabel = f.aircraftLabel;
          }
          if (ef && f.registration && f.registration !== f.icao24.toUpperCase() && (!ef.registration || ef.registration === ef.icao24.toUpperCase())) {
            mergedFlight.registration = f.registration;
          }
          const contactMs = Math.min(nowMs, Math.max(minFetchedAt, (f.lastContact || nowSec) * 1000));
          this.hubFlights.set(f.icao24, {
            flight: mergedFlight,
            fetchedAt: existing ? Math.max(existing.fetchedAt, contactMs) : contactMs
          });
          observed.push(mergedFlight);
          mergedCount++;
        }
      }

      if (observed.length > 0 && typeof this.onFlightsObserved === 'function') {
        this.onFlightsObserved(observed, nowMs);
      }

      this.lastAvioAdsbCount = flights.length;
      this.diagnostics.avioadsb = { status: 'HTTP 200', count: flights.length, error: null, at: new Date().toISOString() };
      return { ok: true, endpoint: useAdsc ? 'adsc' : 'acars', count: flights.length, mergedCount, flights };
    } catch (err) {
      const msg = err?.message || 'AvioADSB 연결 실패';
      this.diagnostics.avioadsb = { status: 'ERROR', count: 0, error: msg, at: new Date().toISOString() };
      return { ok: false, count: 0, mergedCount: 0, error: msg, flights: [] };
    }
  }

  async tryAcquireHarvestLease(ttlSec = this.harvestLeaseTtlSec) {
    if (!this.serverless || !this.upstashUrl || !this.upstashToken) return true;
    try {
      const ttl = Math.max(5, Math.round(Number(ttlSec) || 20));
      const res = await fetch(this.upstashUrl.replace(/\/$/, ''), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.upstashToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(['SET', UPSTASH_HARVEST_LOCK_KEY, this.instanceId, 'NX', 'EX', ttl]),
        signal: AbortSignal.timeout(2500)
      });
      if (!res.ok) return true;
      const json = await res.json();
      if (json?.result === 'OK') {
        this.distributedLeaseStats.acquired++;
        return true;
      }
      if (json?.result === null || json?.result === undefined) {
        this.distributedLeaseStats.skipped++;
        return false;
      }
      return true;
    } catch {
      return true;
    }
  }

  async renewHarvestLease(ttlSec = this.harvestLeaseTtlSec) {
    if (!this.serverless || !this.upstashUrl || !this.upstashToken) return true;
    try {
      const ttl = Math.max(8, Math.round(Number(ttlSec) || 22));
      const res = await fetch(this.upstashUrl.replace(/\/$/, ''), {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${this.upstashToken}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(['SET', UPSTASH_HARVEST_LOCK_KEY, this.instanceId, 'XX', 'EX', ttl]),
        signal: AbortSignal.timeout(2500)
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  /**
   * Bounded request-driven global ADS-B harvest for serverless runtimes (Vercel Fluid Compute).
   * Coalesces concurrent requests so visitor traffic never multiplies upstream API calls,
   * interleaves planet-wide fleet-type sweeps with 155-hub geographic scans,
   * and checkpoints incremental snapshots to Redis every 4 pairs during multi-continent sweeps.
   */
  async harvestServerlessBatch({ lat = null, lon = null, pairs = 2, includeSpecial = false, includeFleetTypes = false, bypassLease = false } = {}) {
    if (this.inFlightServerlessBatch) return this.inFlightServerlessBatch;
    const count = Math.max(1, Math.min(24, Number(pairs) || 1));

    this.inFlightServerlessBatch = (async () => {
      const leaseTtl = count >= 6 ? Math.max(this.harvestLeaseTtlSec, 24) : this.harvestLeaseTtlSec;
      if (!bypassLease && this.serverless && this.upstashUrl && this.upstashToken) {
        const gotLease = await this.tryAcquireHarvestLease(leaseTtl);
        if (!gotLease) {
          await this.syncFromWarmStartIfStale(10_000);
          this.lastServerlessHarvestMs = Date.now();
          return {
            pairsCompleted: 0,
            totalHarvested: 0,
            fleetGroupsCompleted: 0,
            hubCount: this.hubFlights.size,
            leasedByOther: true
          };
        }
      }

      if (this.hasFeederGlobalSnapshot()) {
        const snap = await this.fetchFeederGlobalSnapshot();
        if (this.enableAvioAdsb && Date.now() - this.lastAvioAdsbMs >= this.avioAdsbIntervalMs) {
          await this.fetchAvioAdsbDatalink().catch(() => null);
        }
        if (snap.ok) {
          this.needsImmediateRefresh = false;
          this.lastServerlessHarvestMs = Date.now();
          return {
            pairsCompleted: 1,
            totalHarvested: snap.flights.length,
            fleetGroupsCompleted: 0,
            feederGlobal: true,
            hubCount: this.hubFlights.size,
            leasedByOther: false
          };
        }
      }

      let totalHarvested = 0;
      let pairsCompleted = 0;
      let fleetGroupsCompleted = 0;
      const hasValidCoords = lat !== null && lon !== null && Number.isFinite(Number(lat)) && Number.isFinite(Number(lon));
      const includeFocus = hasValidCoords &&
        (Date.now() - this.lastFocusQuery.at >= 12_000 ||
          this.lastFocusQuery.lat === null ||
          Math.abs(Number(lat) - this.lastFocusQuery.lat) > 2.5 ||
          Math.abs(Number(lon) - this.lastFocusQuery.lon) > 2.5);
      if (includeFocus) {
        this.lastFocusQuery = { lat: Number(lat), lon: Number(lon), at: Date.now() };
      }

      const interPairDelayMs = this.minProviderIntervalMs >= 100
        ? Math.min(2000, this.minProviderIntervalMs + 35)
        : Math.max(0, this.minProviderIntervalMs);
      const conserveAdsbLolQuota = !this.adsbLolApiKey && this.minProviderIntervalMs >= 100;
      const maxFleetGroupsThisBatch = (!conserveAdsbLolQuota || this.hubFlights.size < 2500)
        ? GLOBAL_FLEET_TYPE_GROUPS.length
        : 2;
      const fleetSweepCooldownMs = this.minProviderIntervalMs < 100
        ? 45_000
        : (this.adsbLolApiKey ? 90_000 : 240_000);

      for (let i = 0; i < count; i++) {
        const focusCell = i === 0 && includeFocus ? { lat: Number(lat), lon: Number(lon), _priority: true } : null;
        if (includeFleetTypes && this.minAdsbLolIntervalMs <= 10 && this.lastAdsbLolCallMs > 0) {
          while (Date.now() - this.lastAdsbLolCallMs < this.minAdsbLolIntervalMs) {
            await new Promise((r) => setTimeout(r, 2));
          }
        }
        const nowTick = Date.now();
        const shouldSweepFleet = includeFleetTypes &&
          fleetGroupsCompleted < maxFleetGroupsThisBatch &&
          (nowTick - this.lastFleetSweepFullMs >= fleetSweepCooldownMs) &&
          nowTick >= (this.adsbLolBackoffUntilMs || 0) &&
          (this.lastAdsbLolCallMs === 0 || nowTick - this.lastAdsbLolCallMs >= this.minAdsbLolIntervalMs);

        if (shouldSweepFleet) {
          const [fiCount, fleetRes] = await Promise.all([
            this._harvestAdsbFiOnly(focusCell),
            this.fetchOneFleetTypeGroup()
          ]);
          totalHarvested += fiCount + (fleetRes?.count || 0);
          if (fleetRes?.ok) fleetGroupsCompleted++;
        } else if (conserveAdsbLolQuota) {
          // Keyless adsb.lol has a 500 req/day cap; route all 250NM geographic & oceanic hubs to adsb.fi (86,400/day)
          totalHarvested += await this._harvestAdsbFiOnly(focusCell);
        } else {
          totalHarvested += await this._harvestOnePair(focusCell);
        }
        pairsCompleted++;

        if (i < count - 1) {
          const checkpointStart = Date.now();
          if (this.serverless && this.upstashUrl && this.upstashToken && count >= 6 && pairsCompleted % 4 === 0) {
            await Promise.allSettled([
              !bypassLease ? this.renewHarvestLease(24) : null,
              this.saveWarmStartState()
            ]);
          }
          const remainingDelay = interPairDelayMs - (Date.now() - checkpointStart);
          if (remainingDelay > 0) {
            await new Promise((r) => setTimeout(r, remainingDelay));
          }
        }
      }

      if (!bypassLease && this.serverless && this.upstashUrl && this.upstashToken && count >= 6 && (includeFleetTypes || includeSpecial)) {
        await this.renewHarvestLease(20);
      }

      const laddCooldownMs = conserveAdsbLolQuota ? 3_600_000 : 120_000;
      if (includeFleetTypes && Date.now() - this.lastLaddPiaMs >= laddCooldownMs && Date.now() >= (this.adsbLolBackoffUntilMs || 0)) {
        totalHarvested += await this._fetchLaddAndPiaFeeds().catch(() => 0);
      }

      const specialCooldownMs = this.minProviderIntervalMs < 100 ? 0 : (conserveAdsbLolQuota ? 900_000 : 90_000);
      if (includeSpecial && Date.now() - this.lastSpecialFeedMs >= specialCooldownMs) {
        await this.fetchGlobalSpecialFeeds().catch(() => {});
      }

      if (this.enableAvioAdsb && (includeFleetTypes || includeSpecial) && Date.now() - this.lastAvioAdsbMs >= this.avioAdsbIntervalMs) {
        const avioRes = await this.fetchAvioAdsbDatalink().catch(() => null);
        if (avioRes?.mergedCount) totalHarvested += avioRes.mergedCount;
      }

      this.needsImmediateRefresh = false;
      this.lastServerlessHarvestMs = Date.now();
      return { pairsCompleted, totalHarvested, fleetGroupsCompleted, hubCount: this.hubFlights.size, leasedByOther: false };
    })().finally(() => {
      this.inFlightServerlessBatch = null;
    });

    return this.inFlightServerlessBatch;
  }

  _enqueueFocusAreaThrottled(lat, lon) {
    const now = Date.now();
    // Global throttle: at most 1 priority cell enqueue every 5s across ALL visitors
    if (now - this.lastFocusQuery.at < 5_000) return false;
    const prev = this.lastFocusQuery;
    const movedEnough = prev.lat === null || Math.abs(lat - prev.lat) > 2.5 || Math.abs(lon - prev.lon) > 2.5;
    if (!movedEnough && now - prev.at < 20_000) return false;

    this.lastFocusQuery = { lat, lon, at: now };
    if (this.priorityQueue.length < 4) {
      this.priorityQueue.push({ lat, lon, _priority: true });
    }
    return true;
  }

  async _runSharedColdBoot(lat, lon) {
    if (this.inFlightBoot) return this.inFlightBoot;
    this.inFlightBoot = (async () => {
      const seed = this._resolveColdBootFocusCell(lat, lon) || { lat, lon };
      const [rFocus, rExtra] = await Promise.all([
        this.fetchAdsbFi(seed.lat, seed.lon, 250),
        this.fetchAdsbLol(50.5, 6.0, 250)
      ]);
      if (rFocus.ok) this._mergeIntoHubCache(rFocus.flights);
      if (rExtra.ok) this._mergeIntoHubCache(rExtra.flights);
    })().finally(() => {
      this.inFlightBoot = null;
    });
    return this.inFlightBoot;
  }

  async fetchLiveFlights({ provider = 'opensky', lat = 37.46, lon = 126.44, distNm = 250, focus = false, scheduleBackground = null } = {}) {
    this.lastClientActivityMs = Date.now();

    if (provider === 'adsbfi') {
      // Public-launch safe: serve immediately from shared cache + politely queue priority refresh
      this._ensureHubHarvesterRunning();
      this._enqueueFocusAreaThrottled(lat, lon);
      let nearby = this._filterNearbyCached(lat, lon, distNm);
      if (nearby.length === 0) {
        const bucketKey = this._viewportBucketKey(lat, lon);
        if (Date.now() - (this.viewportScans.get(bucketKey) || 0) >= 30_000) {
          await this.fetchViewportImmediate(lat, lon);
          nearby = this._filterNearbyCached(lat, lon, distNm);
        }
      }

      if (nearby.length > 0 || this.hubFlights.size > 0) {
        return {
          ok: true,
          source: 'adsb-local',
          updatedAt: Date.now(),
          totalRaw: nearby.length,
          flights: nearby
        };
      }
      return {
        ok: false,
        source: 'adsbfi',
        error: `${this.diagnostics.adsbfi.error || 'adsb.fi 대기 중'} / ${this.diagnostics.adsblol.error || 'adsb.lol 대기 중'}`,
        flights: []
      };
    }

    // Global mode priority 1: FlyItalyADSB single-request global (~11,000 flights) if Pro key is configured
    if (this.flyItalyKey && this.flyItalyGlobal) {
      const fiGlobal = await this.fetchFlyItalyGlobal();
      if (fiGlobal.ok && fiGlobal.flights.length > 0) return fiGlobal;
    }

    // Global mode priority 1b: Plug-and-play whole-world feeder snapshot (adsb.lol / adsb.fi / AvioADSB)
    if (this.hasFeederGlobalSnapshot()) {
      const feederSnap = await this.fetchFeederGlobalSnapshot();
      if (feederSnap.ok && feederSnap.flights.length > 0) return feederSnap;
    }

    // Global mode priority 2: OpenSky Network single-request global
    // When hubFlights is already warm, check OpenSky Redis & probe strictly in background (0ms response wait).
    const hasOpenSkyAuth = Boolean((this.clientId && this.clientSecret) || (this.username && this.password));
    let globalRes = { ok: false, error: null, flights: [] };
    if (hasOpenSkyAuth && this.serverless && this.cachedOpenSky.length === 0) {
      const openSkyRedisIntervalMs = Date.now() < this.openSkyBackoffUntilMs ? 60_000 : 15_000;
      const canCheckRedis = Boolean(this.upstashUrl && this.upstashToken && Date.now() - this.lastOpenSkyRedisLoadMs >= openSkyRedisIntervalMs);
      if (canCheckRedis && this.hubFlights.size === 0) {
        const redisHit = await this.loadOpenSkyFromRedis();
        if (redisHit && Array.isArray(redisHit.flights) && redisHit.flights.length > 0 &&
          Date.now() - redisHit.updatedAt < this.pollIntervalMs) {
          return {
            ok: true,
            source: 'opensky',
            cached: true,
            updatedAt: redisHit.updatedAt,
            flights: redisHit.flights
          };
        }
      }
      if ((canCheckRedis && this.hubFlights.size > 0) || (Date.now() >= this.openSkyBackoffUntilMs && !this.inFlightOpenSky)) {
        const runBg = async () => {
          if (canCheckRedis && this.cachedOpenSky.length === 0) {
            await this.loadOpenSkyFromRedis().catch(() => {});
          }
          if (Date.now() >= this.openSkyBackoffUntilMs && !this.inFlightOpenSky && this.cachedOpenSky.length === 0) {
            await this.fetchOpenSky({ scheduleBackground }).catch(() => {});
          }
        };
        if (typeof scheduleBackground === 'function') {
          scheduleBackground(runBg);
        } else {
          runBg().catch(() => {});
        }
      }
    } else if (hasOpenSkyAuth || (this.cachedOpenSky.length > 0 && Date.now() - this.lastOpenSkySuccessMs < 90_000)) {
      globalRes = await this.fetchOpenSky({ scheduleBackground });
      if (globalRes.ok && globalRes.flights.length > 0) {
        return globalRes;
      }
    } else if (!this.serverless && Date.now() >= this.openSkyBackoffUntilMs && !this.inFlightOpenSky) {
      this.fetchOpenSky().catch(() => {});
    }

    // Global mode priority 3: 155-cell + planet-wide fleet-type shared cache (ZERO per-visitor upstream spikes!)
    let backgroundScheduled = false;
    if (this.serverless) {
      const runBgBatch = (pairs, includeFocusCoords = false) => {
        backgroundScheduled = true;
        const wantSpecial = Date.now() - this.lastSpecialFeedMs >= 60_000;
        const task = () => this.harvestServerlessBatch({
          lat: includeFocusCoords ? lat : null,
          lon: includeFocusCoords ? lon : null,
          pairs,
          includeSpecial: wantSpecial,
          includeFleetTypes: this.minProviderIntervalMs >= 100
        });
        if (typeof scheduleBackground === 'function') {
          scheduleBackground(task);
        } else {
          task().catch(() => {});
        }
      };

      if (this.hubFlights.size === 0) {
        // Cold boot: seed local focus hub on adsb.fi + planet-wide fleet Group 0 on adsb.lol in 2 parallel calls (~2,500-3,500 planes in ~0.6s)
        const seedCell = this._resolveColdBootFocusCell(lat, lon);
        await Promise.all([
          this._harvestAdsbFiOnly(seedCell),
          this.fetchOneFleetTypeGroup()
        ]);
        this.viewportScans.set(this._viewportBucketKey(lat, lon), Date.now());
        if (seedCell) {
          this.viewportScans.set(this._viewportBucketKey(seedCell.lat, seedCell.lon), Date.now());
        }
        this.lastServerlessHarvestMs = Date.now();
        runBgBatch(12, false);
      } else {
        if (focus && this.needsViewportFetch(lat, lon)) {
          await this.fetchViewportImmediate(lat, lon);
        }
        if (this.upstashUrl && this.upstashToken && Date.now() - this.lastFollowerRedisSyncMs >= 15_000) {
          const syncTask = () => this.syncFromWarmStartIfStale(15_000);
          if (typeof scheduleBackground === 'function') {
            scheduleBackground(syncTask);
          } else {
            syncTask().catch(() => {});
          }
        }
        const needMoreCells = this.scannedCells.size < GLOBAL_LIVE_HUBS.length;
        const forceImmediate = Boolean(this.needsImmediateRefresh);
        const cooldownMs = forceImmediate ? 0 : (needMoreCells ? 4_500 : 10_000);
        if (Date.now() - this.lastServerlessHarvestMs >= cooldownMs) {
          this.needsImmediateRefresh = false;
          runBgBatch(needMoreCells || forceImmediate ? 10 : 5, focus);
        }
      }
    } else {
      this._ensureHubHarvesterRunning();
      this._enqueueFocusAreaThrottled(lat, lon);
      if (this.hubFlights.size === 0) {
        await this._runSharedColdBoot(lat, lon);
      }
    }

    const hubList = this._getHubSnapshot();
    const scanProgress = {
      completed: this.scannedCells.size,
      total: GLOBAL_LIVE_HUBS.length
    };

    if (hubList.length > 0) {
      const done = scanProgress.completed >= scanProgress.total;
      return {
        ok: true,
        source: 'adsb-global',
        updatedAt: Date.now(),
        totalRaw: this.hubFlights.size,
        scanProgress,
        backgroundScheduled,
        notice: done
          ? null
          : `전 세계 ${scanProgress.total}구역 실시간 스캔 중 (${scanProgress.completed}/${scanProgress.total}) — OpenSky 제한으로 adsb.fi+adsb.lol 통합 수신`,
        flights: hubList
      };
    }

    return {
      ok: false,
      source: 'opensky',
      scanProgress,
      error: `실시간 피드 수신 실패 — OpenSky: ${globalRes.error || '실패'} | adsb.fi: ${this.diagnostics.adsbfi.error || '0대'} | adsb.lol: ${this.diagnostics.adsblol.error || '0대'}`,
      flights: []
    };
  }

  _encodeWarmStartRow(item, savedAtMs) {
    const f = item.flight || {};
    const icao = String(item.icao24 || f.icao24 || '').toLowerCase();
    const call = f.callsign && f.callsign !== icao.toUpperCase() ? f.callsign : '';
    const ageSec = Math.max(0, Math.round((savedAtMs - item.fetchedAt) / 1000));
    const acType = f.aircraftType && f.aircraftType !== 'ADS-B' ? f.aircraftType : '';
    const reg = f.registration && f.registration !== icao.toUpperCase() ? f.registration : '';
    const sqk = f.squawk && f.squawk !== '----' ? f.squawk : '';
    const posSrc = f.positionSource && f.positionSource !== 'ADS-B' && f.positionSource !== 'ADSB' ? f.positionSource : '';
    const flags = (f.isMilitary ? 1 : 0) | (f.oceanicContact ? 2 : 0) | (f.onGround ? 4 : 0);
    const cat = f.category || '';
    const seenPos = f.seenPosSec || 0;
    const row = [
      icao,
      call,
      ageSec,
      Number(Number(f.lat || 0).toFixed(4)),
      Number(Number(f.lon || 0).toFixed(4)),
      Math.round(f.altitudeFt || 0),
      Math.round(f.speedKts || 0),
      Number(Number(f.heading || 0).toFixed(1)),
      Math.round(f.verticalRateFpm || 0),
      acType,
      reg,
      sqk,
      posSrc,
      flags,
      cat,
      seenPos
    ];
    while (row.length > 9 && (row[row.length - 1] === '' || row[row.length - 1] === 0)) {
      row.pop();
    }
    return row;
  }

  _decodeWarmStartRow(row, savedAtMs) {
    if (!Array.isArray(row) || row.length < 9) return null;
    const icao24 = String(row[0] || '').trim().toLowerCase();
    if (!icao24) return null;
    const lat = Number(row[3]);
    const lon = Number(row[4]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

    const ageSec = Math.max(0, Number(row[2]) || 0);
    const fetchedAt = savedAtMs - ageSec * 1000;
    const callsign = String(row[1] || '').trim() || icao24.toUpperCase();
    const altitudeFt = Math.max(0, Math.round(Number(row[5]) || 0));
    const altitudeM = Math.round(altitudeFt * 0.3048);
    const speedKts = Math.max(0, Math.round(Number(row[6]) || 0));
    const speedMs = Number((speedKts * 0.514444).toFixed(1));
    const speedKmh = Math.round(speedKts * 1.852);
    const heading = Number(row[7]) || 0;
    const verticalRateFpm = Math.round(Number(row[8]) || 0);
    const verticalRateMs = Number((verticalRateFpm * 0.00508).toFixed(2));
    const aircraftType = String(row[9] || 'ADS-B').trim() || 'ADS-B';
    const registration = String(row[10] || icao24.toUpperCase()).trim();
    const squawk = String(row[11] || '----').trim() || '----';
    const positionSource = String(row[12] || 'ADS-B').trim() || 'ADS-B';
    const flags = Number(row[13]) || 0;
    const category = row[14] ? String(row[14]) : null;
    const seenPosSec = Number(row[15]) || 0;

    const country = resolveAircraftCountry(icao24, registration, '');
    const csInfo = decodeCallsign(callsign);
    const flight = {
      icao24,
      callsign,
      iataFlight: csInfo?.iataFlight || null,
      airlineName: csInfo?.airlineKo || null,
      originCountry: country.nameKo,
      countryFlag: country.flag,
      countryIso: country.iso,
      aircraftType,
      aircraftLabel: aircraftType !== 'ADS-B' ? aircraftType : 'Live Transponder',
      registration,
      squawk,
      lat,
      lon,
      altitudeM,
      altitudeFt,
      altGeomFt: null,
      speedMs,
      speedKts,
      speedKmh,
      heading,
      verticalRateMs,
      verticalRateFpm,
      onGround: Boolean(flags & 4),
      positionSource,
      category,
      isMilitary: Boolean(flags & 1),
      source: 'adsb-global',
      lastContact: Math.max(0, Math.floor(fetchedAt / 1000) - seenPosSec)
    };
    if (flags & 2) flight.oceanicContact = true;
    if (seenPosSec > 5) flight.seenPosSec = seenPosSec;
    return { icao24, fetchedAt, flight };
  }

  /**
   * Export freshest live flights + active coverage hubs + round-robin cursors for instant cold-boot recovery.
   */
  exportLiveState(nowMs = Date.now()) {
    const flights = [];
    for (const [icao24, entry] of this.hubFlights.entries()) {
      const maxAge = entry.flight?.oceanicContact
        ? Math.max(this.warmStartMaxAgeMs, this.oceanicRetentionMs)
        : this.warmStartMaxAgeMs;
      if (nowMs - entry.fetchedAt > maxAge) continue;
      flights.push({ icao24, fetchedAt: entry.fetchedAt, flight: entry.flight });
    }
    if (flights.length > MAX_WARMSTART_FLIGHTS) {
      flights.sort((a, b) => b.fetchedAt - a.fetchedAt);
      flights.length = MAX_WARMSTART_FLIGHTS;
    }
    const hubs = [];
    for (const [id, entry] of this.activeHubCoverage.entries()) {
      if (nowMs - entry.updatedAt <= 30 * 60_000) {
        hubs.push({ id, ...entry });
      }
    }
    return {
      version: 1,
      savedAt: nowMs,
      hubCursor: this.hubCursor % GLOBAL_LIVE_HUBS.length,
      oceanicCursor: OCEANIC_CORRIDOR_HUBS.length > 0 ? (this.oceanicCursor % OCEANIC_CORRIDOR_HUBS.length) : 0,
      fleetTypeCursor: GLOBAL_FLEET_TYPE_GROUPS.length > 0 ? (this.fleetTypeCursor % GLOBAL_FLEET_TYPE_GROUPS.length) : 0,
      scannedCells: Array.from(this.scannedCells),
      scannedOceanicCorridors: Array.from(this.scannedOceanicCorridors),
      activeHubs: hubs,
      flights
    };
  }

  /**
   * Restore recent live flights (v1 object, v2 compact tuple, and v3 gz:-compressed 25,000-flight format),
   * active terrestrial coverage hubs, and scan cursors immediately on boot.
   */
  importLiveState(data, nowMs = Date.now(), { mergeOnly = false } = {}) {
    if (!data) return 0;
    const hasObjectFlights = Array.isArray(data.flights);
    const hasTupleRows = Array.isArray(data.rows);
    if (!hasObjectFlights && !hasTupleRows) return 0;

    const savedAt = typeof data.savedAt === 'number' ? data.savedAt : nowMs;
    const baseMaxAgeMs = Math.max(this.hubRetentionMs, this.warmStartMaxAgeMs);
    const oceanicMaxAgeMs = Math.max(baseMaxAgeMs, this.oceanicRetentionMs);
    let restored = 0;
    let sawExpiredItems = false;

    const ingestItem = (item) => {
      if (!item?.icao24 || !item?.flight || typeof item.fetchedAt !== 'number') return;
      const ageMs = nowMs - item.fetchedAt;
      const maxAllowed = item.flight?.oceanicContact ? oceanicMaxAgeMs : baseMaxAgeMs;
      if (ageMs < -5000) return;
      if (ageMs > maxAllowed) {
        sawExpiredItems = true;
        return;
      }
      const existing = this.hubFlights.get(item.icao24);
      if (!existing || item.fetchedAt > existing.fetchedAt) {
        this.hubFlights.set(item.icao24, { flight: item.flight, fetchedAt: Math.min(nowMs, item.fetchedAt) });
        restored++;
      }
    };

    if (hasTupleRows) {
      for (let i = 0; i < data.rows.length; i++) {
        ingestItem(this._decodeWarmStartRow(data.rows[i], savedAt));
      }
    }
    if (hasObjectFlights) {
      for (let i = 0; i < data.flights.length; i++) {
        ingestItem(data.flights[i]);
      }
    }

    if (restored === 0 && sawExpiredItems && this.serverless && !mergeOnly && this.hubFlights.size === 0) {
      this.needsImmediateRefresh = true;
    }

    if (Array.isArray(data.activeHubs)) {
      for (const h of data.activeHubs) {
        if (h?.id && typeof h.lat === 'number' && typeof h.lon === 'number' && !h.oceanicCorridor) {
          const incomingUpdatedAt = typeof h.updatedAt === 'number' ? h.updatedAt : nowMs;
          const existingHub = this.activeHubCoverage.get(h.id);
          if (!existingHub || incomingUpdatedAt > existingHub.updatedAt) {
            const cov = {
              lat: h.lat,
              lon: h.lon,
              count: h.count || 3,
              updatedAt: incomingUpdatedAt
            };
            if (typeof h.radiusKm === 'number' && h.radiusKm > 0) cov.radiusKm = h.radiusKm;
            this.activeHubCoverage.set(h.id, cov);
          }
        }
      }
    }
    if (Array.isArray(data.scannedCells) && restored > 0 && !this.needsImmediateRefresh) {
      for (const id of data.scannedCells) {
        if (typeof id === 'string') this.scannedCells.add(id);
      }
    }
    if (Array.isArray(data.scannedOceanicCorridors) && restored > 0 && !this.needsImmediateRefresh) {
      for (const id of data.scannedOceanicCorridors) {
        if (typeof id === 'string') this.scannedOceanicCorridors.add(id);
      }
    }
    if (Number.isInteger(data.hubCursor) && data.hubCursor >= 0) {
      this.hubCursor = data.hubCursor % GLOBAL_LIVE_HUBS.length;
    }
    if (Number.isInteger(data.oceanicCursor) && data.oceanicCursor >= 0 && OCEANIC_CORRIDOR_HUBS.length > 0) {
      this.oceanicCursor = data.oceanicCursor % OCEANIC_CORRIDOR_HUBS.length;
    }
    if (Number.isInteger(data.fleetTypeCursor) && data.fleetTypeCursor >= 0 && GLOBAL_FLEET_TYPE_GROUPS.length > 0) {
      this.fleetTypeCursor = data.fleetTypeCursor % GLOBAL_FLEET_TYPE_GROUPS.length;
    }
    if (!mergeOnly) {
      this.warmRestoredCount = restored;
    }
    return restored;
  }

  async loadWarmStartState({ mergeOnly = false } = {}) {
    if (this.upstashUrl && this.upstashToken) {
      try {
        const res = await fetch(`${this.upstashUrl.replace(/\/$/, '')}/get/${encodeURIComponent(UPSTASH_WARMSTART_KEY)}`, {
          headers: { Authorization: `Bearer ${this.upstashToken}` },
          signal: AbortSignal.timeout(5000)
        });
        if (res.ok) {
          const json = await res.json();
          if (typeof json?.result === 'string' && json.result.length > 2) {
            const rawJson = json.result.startsWith('gz:')
              ? zlib.gunzipSync(Buffer.from(json.result.slice(3), 'base64')).toString('utf8')
              : json.result;
            const n = this.importLiveState(JSON.parse(rawJson), Date.now(), { mergeOnly });
            if (n > 0) return n;
          }
        }
      } catch {
        // Fallback to local warm-start file
      }
    }
    if (this.warmStartFile) {
      try {
        if (fs.existsSync(this.warmStartFile)) {
          const raw = fs.readFileSync(this.warmStartFile, 'utf8');
          return this.importLiveState(JSON.parse(raw), Date.now(), { mergeOnly });
        }
      } catch {
        // Ignore corrupt/missing file
      }
    }
    return 0;
  }

  async syncFromWarmStartIfStale(minIntervalMs = 20_000) {
    if (!this.upstashUrl || !this.upstashToken) return 0;
    const now = Date.now();
    if (now - this.lastFollowerRedisSyncMs < minIntervalMs) return 0;
    this.lastFollowerRedisSyncMs = now;
    const n = await this.loadWarmStartState({ mergeOnly: true });
    this.distributedLeaseStats.followerSyncs++;
    return n;
  }

  async saveWarmStartState() {
    const payload = this.exportLiveState();
    if (payload.flights.length === 0) return false;
    let saved = false;

    if (this.warmStartFile) {
      try {
        const serializedFile = JSON.stringify(payload);
        const dir = path.dirname(this.warmStartFile);
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        const tmp = `${this.warmStartFile}.tmp`;
        fs.writeFileSync(tmp, serializedFile, 'utf8');
        fs.renameSync(tmp, this.warmStartFile);
        saved = true;
      } catch {
        // Non-fatal
      }
    }

    if (this.upstashUrl && this.upstashToken) {
      try {
        // Gzip-Base64 compact tuple serialization fits 25,000+ global flights in ~300-450 KB (< Upstash 1 MB limit)
        let rows = payload.flights.map((item) => this._encodeWarmStartRow(item, payload.savedAt));
        const buildRedisBody = (rowList) => JSON.stringify({
          version: 2,
          savedAt: payload.savedAt,
          hubCursor: payload.hubCursor,
          oceanicCursor: payload.oceanicCursor,
          fleetTypeCursor: payload.fleetTypeCursor,
          scannedCells: payload.scannedCells,
          scannedOceanicCorridors: payload.scannedOceanicCorridors,
          activeHubs: payload.activeHubs,
          rows: rowList
        });
        let redisValue = `gz:${zlib.gzipSync(Buffer.from(buildRedisBody(rows), 'utf8'), { level: 6 }).toString('base64')}`;
        if (redisValue.length > 880_000) {
          const target = Math.max(1000, Math.floor((rows.length * 800_000) / redisValue.length));
          rows = this.sampleEvenly(rows, target);
          redisValue = `gz:${zlib.gzipSync(Buffer.from(buildRedisBody(rows), 'utf8'), { level: 6 }).toString('base64')}`;
        }

        const res = await fetch(this.upstashUrl.replace(/\/$/, ''), {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.upstashToken}`,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(['SET', UPSTASH_WARMSTART_KEY, redisValue, 'EX', this.warmStartRedisTtlSec]),
          signal: AbortSignal.timeout(5000)
        });
        if (res.ok) saved = true;
      } catch {
        // Non-fatal
      }
    }

    if (saved) this.lastWarmPersistAt = new Date().toISOString();
    return saved;
  }

  _ensureWarmPersistRunning() {
    if (this.serverless || this.warmPersistTimer) return;
    if (!this.warmStartFile && !(this.upstashUrl && this.upstashToken)) return;
    this.warmPersistTimer = setInterval(() => {
      this.saveWarmStartState().catch(() => {});
    }, 90_000);
    if (typeof this.warmPersistTimer.unref === 'function') {
      this.warmPersistTimer.unref();
    }
  }

  async _fetchJsonWithFailover(pathSuffix, timeoutMs = 5500, preferProvider = 'adsblol') {
    const now = Date.now();
    const order = preferProvider === 'adsbfi'
      ? [
          { provider: 'adsbfi', url: `${ADSBFI_V2_BASE_URL}${pathSuffix}`, backoff: this.adsbFiBackoffUntilMs },
          { provider: 'adsblol', url: `${ADSBLOL_BASE_URL}${pathSuffix}`, backoff: this.adsbLolBackoffUntilMs }
        ]
      : [
          { provider: 'adsblol', url: `${ADSBLOL_BASE_URL}${pathSuffix}`, backoff: this.adsbLolBackoffUntilMs },
          { provider: 'adsbfi', url: `${ADSBFI_V2_BASE_URL}${pathSuffix}`, backoff: this.adsbFiBackoffUntilMs }
        ];
    const candidates = order.filter((item) => now >= (item.backoff || 0));
    if (candidates.length === 0) {
      return { ok: false, skipped: true, error: 'All single/special providers backed off', data: null, provider: null };
    }

    const cushionMs = this.minProviderIntervalMs >= 100 ? 35 : 0;
    let lastErr = 'upstream unavailable';
    for (const c of candidates) {
      if (c.provider === 'adsbfi') {
        const waitMs = this.minProviderIntervalMs + cushionMs - (Date.now() - this.lastAdsbFiCallMs);
        if (waitMs > 0) {
          await new Promise((r) => setTimeout(r, Math.min(waitMs, this.minProviderIntervalMs + 200)));
        }
        this.lastAdsbFiCallMs = Date.now();
      } else if (c.provider === 'adsblol') {
        const waitMs = this.minAdsbLolIntervalMs + cushionMs - (Date.now() - this.lastAdsbLolCallMs);
        if (waitMs > 0) {
          await new Promise((r) => setTimeout(r, Math.min(waitMs, this.minAdsbLolIntervalMs + 200)));
        }
        this.lastAdsbLolCallMs = Date.now();
      }
      try {
        const res = await fetch(c.url, {
          headers: c.provider === 'adsblol'
            ? this._adsbLolHeaders()
            : { Accept: 'application/json', 'User-Agent': USER_AGENT },
          signal: AbortSignal.timeout(timeoutMs)
        });
        if (!res.ok) {
          lastErr = `${c.provider} HTTP ${res.status}`;
          if (res.status === 429 || res.status === 403) {
            const backoffMs = this._computeBackoffMs(res, 60_000);
            if (c.provider === 'adsblol') this.adsbLolBackoffUntilMs = Date.now() + backoffMs;
            else this.adsbFiBackoffUntilMs = Date.now() + backoffMs;
          }
          continue;
        }
        const data = await res.json();
        return { ok: true, provider: c.provider, data };
      } catch (err) {
        lastErr = err?.message || `${c.provider} fetch error`;
      } finally {
        if (this.minProviderIntervalMs >= 100) {
          if (c.provider === 'adsbfi') this.lastAdsbFiCallMs = Date.now();
          else this.lastAdsbLolCallMs = Date.now();
        }
      }
    }
    return { ok: false, error: lastErr, data: null, provider: null };
  }

  /**
   * Dedicated 5-second high-frequency live tracking for a single selected/followed aircraft.
   * Uses adsb.lol /v2/icao/{hex} with automatic failover to adsb.fi /api/v2/icao/{hex}.
   * Globally cached (5s TTL), deduplicated, and rate-guarded so concurrent viewers never burst upstream.
   */
  async fetchSingleAircraftLive(icao24) {
    const hex = String(icao24 || '').trim().toLowerCase();
    if (!/^[0-9a-f]{4,8}$/.test(hex)) {
      return { ok: false, error: 'Invalid ICAO24 hex', flight: null };
    }
    const now = Date.now();
    const cached = this.singleAircraftCache.get(hex);
    if (cached && now - cached.at < 5000) {
      return { ok: Boolean(cached.flight), cached: true, flight: cached.flight };
    }
    if (this.singleAircraftInFlight.has(hex)) {
      return this.singleAircraftInFlight.get(hex);
    }

    if (this.singleIcaoMinIntervalMs > 0 && this.lastSingleIcaoUpstreamMs > 0 &&
      now - this.lastSingleIcaoUpstreamMs < this.singleIcaoMinIntervalMs) {
      this.singleIcaoThrottledCount++;
      const hubEntry = this.hubFlights.get(hex);
      if (hubEntry && hubEntry.flight) {
        return { ok: true, cached: true, throttled: true, flight: hubEntry.flight };
      }
      return { ok: false, skipped: true, throttled: true, error: '단일 항공기 실시간 조회 속도 제한', flight: null };
    }
    this.lastSingleIcaoUpstreamMs = now;

    const work = (async () => {
      this.upstreamCallCounts.singleIcao++;
      const res = await this._fetchJsonWithFailover(`/icao/${encodeURIComponent(hex)}`, 5500);
      if (!res.ok) {
        return { ok: false, skipped: Boolean(res.skipped), error: res.error, flight: null };
      }
      const data = res.data;
      const list = Array.isArray(data?.ac) ? data.ac : (Array.isArray(data?.aircraft) ? data.aircraft : []);
      const nowSec = Math.floor(Date.now() / 1000);
      let parsed = null;
      for (const ac of list) {
        const f = parseAdsbFiAircraft(ac, nowSec, res.provider || 'adsblol');
        if (f) {
          parsed = f;
          break;
        }
      }
      this.singleAircraftCache.set(hex, { at: Date.now(), flight: parsed });
      if (this.singleAircraftCache.size > 400) {
        const oldest = this.singleAircraftCache.keys().next().value;
        if (oldest) this.singleAircraftCache.delete(oldest);
      }
      if (parsed && !parsed.onGround) {
        this._mergeIntoHubCache([parsed]);
      }
      return { ok: Boolean(parsed), cached: false, provider: res.provider, flight: parsed };
    })().finally(() => {
      this.singleAircraftInFlight.delete(hex);
    });

    this.singleAircraftInFlight.set(hex, work);
    return work;
  }

  /**
   * Fetch global military (/mil) and emergency squawk (/sqk/7700|7600|7500) aircraft worldwide.
   * Splits load 50/50 across adsb.lol v2 (/mil) and adsb.fi v2 (/sqk) with automatic cross-failover.
   */
  async fetchGlobalSpecialFeeds() {
    const sqkList = ['7700', '7600', '7500'];
    const sqk = sqkList[this.specialFeedCycle % sqkList.length];
    this.specialFeedCycle++;

    const merged = [];
    let milCount = 0;
    let emergencyCount = 0;
    let usedProvider = null;

    this.upstreamCallCounts.special++;
    const milRes = await this._fetchJsonWithFailover('/mil', 6500, 'adsblol');
    if (milRes.ok) {
      usedProvider = milRes.provider;
      const list = Array.isArray(milRes.data?.ac) ? milRes.data.ac : (Array.isArray(milRes.data?.aircraft) ? milRes.data.aircraft : []);
      const nowSec = Math.floor(Date.now() / 1000);
      for (const ac of list) {
        const f = parseAdsbFiAircraft(ac, nowSec, milRes.provider || 'adsblol');
        if (f && !f.onGround) {
          f.isMilitary = true;
          merged.push(f);
          milCount++;
        }
      }
    }

    // Also poll emergency squawk on adsb.fi v2 (automatic failover to adsb.lol if adsb.fi is backed off)
    const sqkToCheck = this.specialFeedCycle % 2 === 1 ? '7700' : sqk;
    this.upstreamCallCounts.special++;
    const emRes = await this._fetchJsonWithFailover(`/sqk/${sqkToCheck}`, 5500, 'adsbfi');
    if (emRes.ok) {
      usedProvider = usedProvider || emRes.provider;
      const list = Array.isArray(emRes.data?.ac) ? emRes.data.ac : (Array.isArray(emRes.data?.aircraft) ? emRes.data.aircraft : []);
      const nowSec = Math.floor(Date.now() / 1000);
      for (const ac of list) {
        const f = parseAdsbFiAircraft(ac, nowSec, emRes.provider || 'adsblol');
        if (f && !f.onGround) {
          merged.push(f);
          emergencyCount++;
        }
      }
    }

    if (merged.length > 0) {
      this._mergeIntoHubCache(merged);
    }
    this.lastSpecialFeedMs = Date.now();
    this.specialFeeds = {
      milCount,
      emergencyCount,
      provider: usedProvider,
      lastAt: new Date().toISOString()
    };
    return { ok: Boolean(milRes.ok || emRes.ok), provider: usedProvider, milCount, emergencyCount };
  }

  _ensureSpecialFeedRunning() {
    if (this.serverless || this.specialFeedTimer) return;
    // Initial gentle sweep 6s after boot so military & 7700 emergency traffic show up immediately
    const initial = setTimeout(() => {
      this.fetchGlobalSpecialFeeds().catch(() => {});
    }, 6000);
    if (typeof initial.unref === 'function') initial.unref();

    this.specialFeedTimer = setInterval(async () => {
      if (this.specialFeedBusy) return;
      this.specialFeedBusy = true;
      try {
        await this.fetchGlobalSpecialFeeds();
        await this.fetchGlobalFleetTypesBatch({ groups: 2, includeLaddPia: true }).catch(() => {});
        if (this.enableAvioAdsb) {
          await this.fetchAvioAdsbDatalink().catch(() => null);
        }
      } finally {
        this.specialFeedBusy = false;
      }
    }, 65_000);
    if (typeof this.specialFeedTimer.unref === 'function') {
      this.specialFeedTimer.unref();
    }
  }

  sampleEvenly(list, limit) {
    if (list.length <= limit) return list;
    const step = list.length / limit;
    const result = [];
    for (let i = 0; i < limit; i++) {
      result.push(list[Math.floor(i * step)]);
    }
    return result;
  }

  getStatus() {
    return {
      authenticated: Boolean((this.clientId && this.clientSecret) || (this.username && this.password)),
      flyItalyGlobalEnabled: Boolean(this.flyItalyKey && this.flyItalyGlobal),
      adsbLolKeyConfigured: Boolean(this.adsbLolApiKey),
      feederGlobalEnabled: this.hasFeederGlobalSnapshot(),
      lastSuccessAt: this.lastOpenSkySuccessMs ? new Date(this.lastOpenSkySuccessMs).toISOString() : null,
      lastError: this.lastOpenSkyError,
      cachedOpenSkyCount: this.cachedOpenSky.length,
      hubAggregatedCount: this.hubFlights.size,
      activeCoverageHubsCount: this.activeHubCoverage.size,
      scanProgress: {
        completed: this.scannedCells.size,
        total: GLOBAL_LIVE_HUBS.length
      },
      oceanicCorridors: {
        completed: this.scannedOceanicCorridors.size,
        total: OCEANIC_CORRIDOR_HUBS.length
      },
      fleetTypeSweep: {
        cursor: this.fleetTypeCursor,
        totalGroups: GLOBAL_FLEET_TYPE_GROUPS.length,
        lastFullSweepAt: this.lastFleetSweepFullMs ? new Date(this.lastFleetSweepFullMs).toISOString() : null
      },
      openSkyUnion: {
        lastIngestedCount: this.openSkyIngestedCount,
        lastIngestAt: this.lastOpenSkyIngestAt
      },
      feederRelay: {
        lastIngestedCount: this.feederRelayIngestedCount,
        lastIngestAt: this.lastFeederRelayAt,
        lastSource: this.lastFeederRelaySource
      },
      avioAdsb: {
        enabled: this.enableAvioAdsb,
        keyConfigured: Boolean(this.avioAdsbKey),
        lastCount: this.lastAvioAdsbCount,
        lastAt: this.lastAvioAdsbMs ? new Date(this.lastAvioAdsbMs).toISOString() : null
      },
      specialFeeds: { ...this.specialFeeds },
      warmStart: {
        restoredOnBoot: this.warmRestoredCount,
        lastPersistAt: this.lastWarmPersistAt,
        maxFlights: MAX_WARMSTART_FLIGHTS
      },
      distributedLease: { ...this.distributedLeaseStats },
      singleIcaoThrottledCount: this.singleIcaoThrottledCount,
      upstreamCallCounts: { ...this.upstreamCallCounts },
      backoffActive: {
        opensky: Date.now() < this.openSkyBackoffUntilMs,
        adsbfi: Date.now() < this.adsbFiBackoffUntilMs,
        adsblol: Date.now() < this.adsbLolBackoffUntilMs,
        avioadsb: Date.now() < this.avioAdsbBackoffUntilMs
      },
      diagnostics: this.diagnostics
    };
  }
}

export { LiveAdsbClient as OpenSkyClient };
