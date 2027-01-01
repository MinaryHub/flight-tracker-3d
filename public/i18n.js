// Bilingual i18n module for AeroGlobe 3D (English default, Korean toggleable).
// Zero external dependencies; usable in both browser and Node.js unit tests.

export const I18N_DICTIONARY = {
  en: {
    pageTitle: 'AeroGlobe 3D — Global Live ADS-B Flight Tracker',
    langToggleTitle: 'Switch language (EN / 한국어)',
    langButton: '한국어',
    themeToggleTitle: 'Toggle Light / Dark theme (T)',

    // Top HUD
    modeGlobal: 'Global',
    modeGlobalTitle: 'Global live ADS-B coverage across 155 hubs & global fleet feeds',
    modeLocal: 'Nearby',
    modeLocalTitle: 'Live ADS-B within 250 NM of current camera center',
    refreshTitle: 'Refresh live ADS-B now',
    refreshAriaLabel: 'Refresh live ADS-B',
    mobileSearch: 'Search',
    mobileList: 'List',
    connectingLive: 'Connecting to live ADS-B...',
    livePrefix: 'Live',
    liveUnit: '',
    searchPlaceholder: 'Search flight, airport (ICN), airline, country, type',
    searchAriaLabel: 'Search live aircraft and airports',
    closePanelAria: 'Close',
    zoomInAria: 'Zoom in',
    zoomOutAria: 'Zoom out',
    listToggleBtn: 'List',
    listToggleTitle: 'Open live flight list',
    coverageBtn: 'Coverage',
    coverageBtnTitle: 'Why mid-ocean & radar-edge flights are limited on free feeds',
    coverageBtnAria: 'Free ADS-B radar and oceanic coverage limitations',
    coverageCardTitle: 'Free Radar & Oceanic Coverage Limits',
    coverageTagVhf: '~250 NM VHF',
    coveragePointVhf: 'Ground & Coastal ADS-B (~250 NM / 450 km): 1090 MHz signals travel line-of-sight, so ground antennas cannot reach mid-ocean or remote airspace beyond Earth’s horizon.',
    coverageTagSat: 'Free SAT / HFDL',
    coveragePointSat: 'Paid vs Free Satellite Feeds: Global space-based ADS-B constellations (Aireon, Spire) are commercial paid APIs. Over oceans, only aircraft downlinking via free community ADS-C, shortwave HFDL, or SATCOM feeds appear.',
    coverageTagPure: '100% Live Only',
    coveragePointPure: 'Zero Position Estimation: Route dead-reckoning is disabled. Aircraft entering free-feed blind spots disappear until a genuine live signal is received again.',
    oceanicHintText: 'Outside ~250 NM ground ADS-B range: only aircraft with free ADS-C / HFDL satellite downlinks appear (no estimated positions).',
    oceanicHintMore: 'Why?',

    // Bottom HUD Layers & Presets
    toggleRotate: 'Auto Rotate',
    toggleDayNight: 'Day/Night',
    toggleTrails: 'Trails',
    togglePlaces: 'Places',
    toggleAirports: 'Airports',
    presetKorea: 'East Asia',
    presetWorld: 'World',
    presetEurope: 'Europe',
    presetNorthAmerica: 'N. America',
    presetMiddleEast: 'Middle East',
    presetAtlantic: 'N. Atlantic',
    presetPacific: 'Pacific',

    // Bottom-Right Legend & Filters
    legendAltTitle: 'ALT (FT)',
    legendTypeTitle: 'Filter',
    filterHeavy: 'Heavy',
    filterHeavyTitle: 'Filter super-heavy 4-engine & widebody jets',
    filterCargo: 'Cargo',
    filterCargoTitle: 'Filter cargo freighters only',
    filterProp: 'Prop',
    filterPropTitle: 'Filter propeller & light aircraft only',
    filterHeli: 'Heli',
    filterHeliTitle: 'Filter helicopters only',
    filterMilitary: 'Mil',
    filterMilitaryTitle: 'Filter military aircraft only',
    filterClear: 'All ✕',
    filterClearTitle: 'Clear category filter',

    // Flight List Panel
    listTitle: 'Live Airborne Flights',
    listWaiting: 'Waiting for live telemetry...',
    listEmptySub: 'No live aircraft received',
    listEmptyBody: 'Waiting for live ADS-B signals, no flights match your filter, or this area lies outside free ground ADS-B range (~250 NM) with no estimated positions.',
    listSearchSummary: 'Showing top {shown} of {total} matching flights',
    listLiveSummary: 'Showing {shown} nearest of {total} live flights',

    // Flight Detail Panel
    originLabel: 'ORIGIN',
    destLabel: 'DESTINATION',
    routeLookupShort: 'Lookup...',
    routeLookupLong: 'Looking up route...',
    routeUnavailableCode: 'N/A',
    routeUnavailableOrigin: 'No origin',
    routeUnavailableDest: 'No destination',
    routeUnavailableNote: 'No public route (private, charter, or military)',
    routeOriginFallback: 'Origin Airport',
    routeDestFallback: 'Destination',
    routeActive: 'In Flight',
    routeRemain: '{km} km left · ~{dur}',
    routeTotal: 'Total {km} km',
    specsHeader: 'Aircraft · Avionics · Upper Air',
    specModel: 'Manufacturer · Type',
    specOwner: 'Operator · Owner',
    specCategory: 'Category · Built',
    specAirspeed: 'Mach · Airspeed',
    specNav: 'Target Alt · QNH',
    specWeather: 'Wind · OAT',
    specSignal: 'Feed · Signal',
    altLabel: 'ALTITUDE',
    speedLabel: 'GROUND SPEED',
    headingLabel: 'TRUE TRACK',
    coordsLabel: 'COORDS (LAT / LON)',
    profileHeader: 'Live Altitude History',
    profileAccumulating: 'Collecting points (1)',
    metaReg: 'REG',
    metaCountry: 'COUNTRY',
    followBtn: 'Follow',
    unfollowBtn: 'Unfollow',
    centerBtn: 'Center',
    shareBtn: 'Share',
    shareTitle: 'Copy shareable tracking link',
    shareCopied: 'Copied ✓',
    sharePrompt: 'Copy share link:',

    // Flight Phases & Avionics
    phaseEmergency7700: 'Emergency (7700)',
    phaseEmergency7600: 'Radio Failure (7600)',
    phaseEmergency7500: 'Hijack Alert (7500)',
    phaseGround: 'On Ground',
    phaseTakeoff: 'Takeoff / Climb',
    phaseClimbing: 'Climbing',
    phaseApproach: 'Approach / Landing',
    phaseDescending: 'Descending',
    phaseCruise: 'Cruise · FL{fl}',
    phaseAirborne: 'Airborne',
    sqk7700: 'SQK 7700 · Emergency',
    sqk7600: 'SQK 7600 · Radio Fail',
    sqk7500: 'SQK 7500 · Hijack',
    emergencyShort7700: 'Emergency',
    emergencyShort7600: 'Radio Fail',
    emergencyShort7500: 'Hijack',
    emergencyBannerTitle: 'Emergency Squawk',

    // Detail Values & Status
    civilianAircraft: 'Civil / General Aviation',
    statusLookingUp: 'Loading...',
    statusDbReady: 'DB Connected',
    statusAdsbLive: 'Live ADS-B',
    noData: 'N/A',
    notReceived: 'N/A',
    builtYear: 'Built {year}',
    lastSignalPrefix: 'Last live {age}',
    justNow: 'Just now',
    secAgo: '{s}s ago',
    minSecAgo: '{m}m {s}s ago',
    durHm: '{h}h {m}m',
    durM: '{m}m',

    // Source Strip Messages
    srcOpenSky: 'LIVE · OpenSky Network (Global)',
    srcFlyItaly: 'LIVE · FlyItalyADSB (Global)',
    srcGridScanning: 'LIVE · Scanning Global Grid ({done}/{total} cells)',
    srcGridComplete: 'LIVE · Global {total}-Cell ADS-B Grid',
    srcLocalDual: 'LIVE · adsb.fi + adsb.lol (250 NM)',
    srcAdsbLol: 'LIVE · adsb.lol (250 NM Radius)',
    srcAdsbFi: 'LIVE · adsb.fi (250 NM Radius)',
    srcHolding: 'LIVE (Holding recent positions)',
    srcWaiting: 'Waiting for live ADS-B feed',
    srcLoading: 'Fetching live ADS-B...',
    srcWakingBackend: 'Waking up live ADS-B server...',
    noticeWakingBackend: 'Live server is waking from standby (~15–40s). Connecting automatically...',
    errBackendHttp: 'Backend error (HTTP {status})',
    errNetwork: 'Server connection error ({msg})',
    errFeedFallback: 'Unable to fetch live ADS-B data. Retrying automatically.',
    errOpenSkyRateLimit: 'OpenSky rate limit exceeded (HTTP 429)',
    errOpenSkyRetry: '{reason} (retrying in {sec}s)',
    errOpenSkyHttp: 'OpenSky response error (HTTP {status})',
    errOpenSkyTimeout: 'OpenSky request timed out',
    errOpenSkyConnect: 'Unable to connect to OpenSky Network',
    errAdsbFiRateLimit: 'adsb.fi rate limit exceeded (HTTP 429)',
    errAdsbFiHttp: 'adsb.fi response error (HTTP {status})',
    errAdsbFiTimeout: 'adsb.fi request timed out',
    errAdsbFiConnect: 'Unable to connect to adsb.fi',
    noticeOpenSkyFailover: 'OpenSky temporarily limited — receiving live adsb.fi ADS-B (250 NM radius)',
    errDirectFeedUnavailable: 'Unable to reach live ADS-B feed. Retrying automatically.',

    // Airport METAR Board
    metarHeader: 'Live Airport Weather (NOAA METAR)',
    metarTempLabel: 'TEMP / DEWPOINT',
    metarWindLabel: 'WIND',
    metarVisLabel: 'VISIBILITY',
    metarQnhLabel: 'PRESSURE (QNH)',
    metarLoading: 'Loading weather data...',
    metarCalm: 'Calm',
    metarNoRaw: 'No raw report',
    metarUnavailable: 'Unavailable',
    metarNoInfo: 'METAR weather not available',
    metarConnectErr: 'Cannot reach METAR server',
    metarLatest: 'Latest',
    airportFlightsHeader: 'Linked & Nearby Flights (180 km)',
    airportFlightsCount: '{n}',
    airportFlightsEmpty: 'No live flights within 180 km of this airport.<br/>Switch to Nearby mode or zoom in.',
    aptArrival: 'ARR',
    aptDeparture: 'DEP',
    aptFilterAll: 'All',
    aptFilterArr: 'ARR',
    aptFilterDep: 'DEP',
    aptFilterNear: 'Near',

    // Watchlist & List Controls
    watchBtn: 'Watch',
    watchingBtn: '★ Watching',
    watchTitle: 'Pin this flight to Watchlist',
    listSortNearest: 'Nearest',
    listSortAlt: 'Altitude ↓',
    listSortSpeed: 'Speed ↓',
    listSortCallsign: 'Callsign',
    listAltAll: 'All Alt',
    listAltLow: '< 15k ft',
    listAltMid: '15k–28k ft',
    listAltHigh: '28k+ ft',
    listAltVertical: 'Climb/Desc',
    listWatchOnly: '★ Watch',
    listWatchOnlyTitle: 'Show watched flights only',

    // Globe Canvas Tags
    globeLastSeen: 'Last ADS-B',

    // Emitter Categories
    catA1: 'Light',
    catA2: 'Small',
    catA3: 'Large',
    catA4: 'High Vortex Large',
    catA5: 'Heavy',
    catA6: 'High Performance',
    catA7: 'Rotorcraft',
    catB1: 'Glider',
    catB2: 'Lighter-than-air',
    catB4: 'Ultralight',
    catB6: 'UAV / Drone',

    // Unified Airport Search, Breadcrumbs & Mobile Filters
    airportSearchBadge: 'AIRPORT',
    airportBoardAction: 'METAR · Board →',
    listAirportAndFlightsSummary: '{airports} airports · {shown} of {total} flights',
    listAirportsOnlySummary: '{airports} matching airports',
    jumpAirportTitle: 'Open airport weather & flight board',
    backToAirport: '← {code} Airport Board',
    backToFlight: '← {callsign} Flight',
    shareAirportTitle: 'Copy shareable airport board link',
    mobileLayersAria: 'Layers & filters'
  },

  ko: {
    pageTitle: 'AeroGlobe 3D — 전 세계 실시간 ADS-B 항공기 추적기',
    langToggleTitle: '언어 전환 (English / 한국어)',
    langButton: 'EN',
    themeToggleTitle: '라이트 / 다크 테마 전환 (T)',

    // Top HUD
    modeGlobal: '전세계',
    modeGlobalTitle: '전 세계 155개 허브 및 글로벌 기종 통합 수신',
    modeLocal: '주변',
    modeLocalTitle: '현재 화면 중심 반경 250NM 실시간 ADS-B',
    refreshTitle: '실시간 ADS-B 즉시 새로고침',
    refreshAriaLabel: '실시간 ADS-B 새로고침',
    mobileSearch: '검색',
    mobileList: '목록',
    connectingLive: '실시간 ADS-B 연결 중...',
    livePrefix: '실시간',
    liveUnit: '대',
    searchPlaceholder: '편명, 공항(ICN/인천), 항공사, 국적, 기종 검색',
    searchAriaLabel: '실시간 항공기 및 공항 검색',
    closePanelAria: '닫기',
    zoomInAria: '확대',
    zoomOutAria: '축소',
    listToggleBtn: '목록',
    listToggleTitle: '실시간 항공편 목록 열기',
    coverageBtn: '수신 한계',
    coverageBtnTitle: '무료 피드의 공해·레이더 외곽 항공기 표시 제약 안내',
    coverageBtnAria: '무료 ADS-B 수신 범위 및 공해상 제약 안내',
    coverageCardTitle: '무료 레이더 수신 범위 및 공해상 제약',
    coverageTagVhf: '지상 ~450km',
    coveragePointVhf: '지상·해안 ADS-B 한계 (약 450 km / 250 NM): 1090 MHz 전파는 직진성 한계로 지구 곡률 너머 원양·오지 공역까지 도달하지 못합니다.',
    coverageTagSat: '무료 위성·단파',
    coveragePointSat: '유료 위성 ADS-B 미연동: 전 지구 위성 ADS-B(Aireon·Spire 등)는 유료 상용 API입니다. 공해상에서는 무료 공개 위성·단파 데이터링크(ADS-C·HFDL·SATCOM) 송신 기체만 포착됩니다.',
    coverageTagPure: '100% 실측 전용',
    coveragePointPure: '위치 추정 미사용: 가상 경로 추정(Dead-Reckoning)을 배제하므로, 무료 수신 음영 구역에 진입한 항공기는 실제 신호가 재수신될 때까지 표시되지 않습니다.',
    oceanicHintText: '지상 ADS-B(~450km) 외곽 공역: 유료 위성·위치 추정 없이 무료 위성·단파(ADS-C·HFDL) 실측 수신 기체만 표시됩니다.',
    oceanicHintMore: '자세히',

    // Bottom HUD Layers & Presets
    toggleRotate: '자동 회전',
    toggleDayNight: '밤/낮 그림자',
    toggleTrails: '비행 궤적',
    togglePlaces: '주요 지명',
    toggleAirports: '공항 허브',
    presetKorea: '한국·동아시아',
    presetWorld: '전 세계',
    presetEurope: '유럽',
    presetNorthAmerica: '북미',
    presetMiddleEast: '중동',
    presetAtlantic: '북대서양',
    presetPacific: '태평양',

    // Bottom-Right Legend & Filters
    legendAltTitle: '고도 (FT)',
    legendTypeTitle: '기종 필터',
    filterHeavy: '대형',
    filterHeavyTitle: '초대형 4발 · 광동체 여객기만 보기',
    filterCargo: '화물',
    filterCargoTitle: '화물기만 보기',
    filterProp: '경비행',
    filterPropTitle: '경비행기 · 프로펠러만 보기',
    filterHeli: '헬기',
    filterHeliTitle: '헬리콥터만 보기',
    filterMilitary: '군용',
    filterMilitaryTitle: '군용기 · 전투기만 보기',
    filterClear: '전체 ✕',
    filterClearTitle: '필터 초기화',

    // Flight List Panel
    listTitle: '실시간 비행 중 항공기',
    listWaiting: '실시간 수신 대기 중',
    listEmptySub: '수신된 실시간 항공기가 없습니다',
    listEmptyBody: '실시간 ADS-B 신호 대기 중이거나 검색 조건에 맞는 기체가 없으며, 무료 지상 레이더(~450km) 외곽 음영 구역은 위치 추정 없이 실측 수신 기체만 표시됩니다.',
    listSearchSummary: '검색 결과 {total}대 중 상위 {shown}대',
    listLiveSummary: '실시간 {total}대 중 현재 화면 인접 {shown}대',

    // Flight Detail Panel
    originLabel: '출발지',
    destLabel: '목적지',
    routeLookupShort: '조회 중...',
    routeLookupLong: '출발·목적지 조회 중...',
    routeUnavailableCode: '미공개',
    routeUnavailableOrigin: '출발지 없음',
    routeUnavailableDest: '목적지 없음',
    routeUnavailableNote: '비정기·개인·군용 등 공개 노선 없음',
    routeOriginFallback: '출발 공항',
    routeDestFallback: '목적 공항',
    routeActive: '실시간 운항 중',
    routeRemain: '잔여 {km} km · 약 {dur}',
    routeTotal: '총 {km} km',
    specsHeader: '기체 상세 · 항전 · 상공 기상',
    specModel: '제조사 · 기종',
    specOwner: '운항 · 소유사',
    specCategory: '기체 등급 · 기령',
    specAirspeed: '마하 · 대기속도',
    specNav: '목표고도 · QNH',
    specWeather: '상공 바람 · 외기온',
    specSignal: '수신방식 · 신호',
    altLabel: '고도 (ALTITUDE)',
    speedLabel: '대지속도 (SPEED)',
    headingLabel: '진방위 (TRUE TRACK)',
    coordsLabel: '좌표 (LAT / LON)',
    profileHeader: '실시간 수신 고도 추이',
    profileAccumulating: '수신 포인트 누적 중 (1개)',
    metaReg: '등록번호',
    metaCountry: '국적',
    followBtn: '카메라 추적',
    unfollowBtn: '추적 해제',
    centerBtn: '위치 이동',
    shareBtn: '공유',
    shareTitle: '이 항공기 추적 링크 복사',
    shareCopied: '복사됨 ✓',
    sharePrompt: '공유 링크를 복사하세요:',

    // Flight Phases & Avionics
    phaseEmergency7700: '비상 (7700)',
    phaseEmergency7600: '통신두절 (7600)',
    phaseEmergency7500: '긴급 (7500)',
    phaseGround: '지상',
    phaseTakeoff: '이륙·상승',
    phaseClimbing: '상승 중',
    phaseApproach: '접근·착륙',
    phaseDescending: '하강 중',
    phaseCruise: '순항 · FL{fl}',
    phaseAirborne: '비행 중',
    sqk7700: 'SQK 7700 · 비상',
    sqk7600: 'SQK 7600 · 통신두절',
    sqk7500: 'SQK 7500 · 긴급',
    emergencyShort7700: '비상',
    emergencyShort7600: '통신두절',
    emergencyShort7500: '긴급',
    emergencyBannerTitle: '비상 스쿼크 감지',

    // Detail Values & Status
    civilianAircraft: '민간 · 일반 항공기',
    statusLookingUp: '조회 중...',
    statusDbReady: 'DB 연동 완료',
    statusAdsbLive: 'ADS-B 실시간',
    noData: '정보 없음',
    notReceived: '미수신',
    builtYear: '{year}년 제작',
    lastSignalPrefix: '마지막 수신 {age}',
    justNow: '방금 수신',
    secAgo: '{s}초 전',
    minSecAgo: '{m}분 {s}초 전',
    durHm: '{h}시간 {m}분',
    durM: '{m}분',

    // Source Strip Messages
    srcOpenSky: 'LIVE · OpenSky Network (전 세계 전체)',
    srcFlyItaly: 'LIVE · FlyItalyADSB (전 세계 전체)',
    srcGridScanning: 'LIVE · 전 세계 스캔 중 ({done}/{total}구역)',
    srcGridComplete: 'LIVE · 전 세계 {total}구역 실시간 ADS-B',
    srcLocalDual: 'LIVE · adsb.fi + adsb.lol (주변 250NM)',
    srcAdsbLol: 'LIVE · adsb.lol (화면 반경 250NM)',
    srcAdsbFi: 'LIVE · adsb.fi (화면 반경 250NM)',
    srcHolding: 'LIVE (최근 수신 위치 유지 중)',
    srcWaiting: '실시간 ADS-B 연결 대기 중',
    srcLoading: '실시간 ADS-B 수신 중...',
    srcWakingBackend: '실시간 ADS-B 서버 깨우는 중...',
    noticeWakingBackend: '실시간 서버를 깨우는 중입니다 (무료 서버 콜드스타트, 약 15~40초). 준비되면 자동으로 연결됩니다...',
    errBackendHttp: '백엔드 응답 오류 (HTTP {status})',
    errNetwork: '서버 연결 오류 ({msg})',
    errFeedFallback: '실시간 ADS-B 데이터를 가져오지 못했습니다. 잠시 후 자동 재시도합니다.',
    errOpenSkyRateLimit: 'OpenSky 요청 한도 초과 (HTTP 429)',
    errOpenSkyRetry: '{reason} ({sec}초 후 재시도)',
    errOpenSkyHttp: 'OpenSky 응답 오류 (HTTP {status})',
    errOpenSkyTimeout: 'OpenSky 응답 시간 초과',
    errOpenSkyConnect: 'OpenSky Network에 연결할 수 없습니다',
    errAdsbFiRateLimit: 'adsb.fi 요청 한도 초과 (HTTP 429)',
    errAdsbFiHttp: 'adsb.fi 응답 오류 (HTTP {status})',
    errAdsbFiTimeout: 'adsb.fi 응답 시간 초과',
    errAdsbFiConnect: 'adsb.fi에 연결할 수 없습니다',
    noticeOpenSkyFailover: 'OpenSky 일시 제한으로 현재 화면 중심 adsb.fi 실시간 ADS-B(반경 250NM) 수신 중',
    errDirectFeedUnavailable: '실시간 ADS-B 피드에 연결할 수 없습니다. 잠시 후 자동 재시도합니다.',

    // Airport METAR Board
    metarHeader: '실시간 공항 기상 (NOAA METAR)',
    metarTempLabel: '기온 / 이슬점',
    metarWindLabel: '풍향 / 풍속',
    metarVisLabel: '시정',
    metarQnhLabel: '기압 (QNH)',
    metarLoading: '기상 데이터를 불러오는 중...',
    metarCalm: '바람 약함',
    metarNoRaw: '원문 없음',
    metarUnavailable: '미수신',
    metarNoInfo: 'METAR 기상 정보 없음',
    metarConnectErr: 'METAR 기상 서버 연결 불가',
    metarLatest: '최신',
    airportFlightsHeader: '실시간 연계 · 반경 180km 항공기',
    airportFlightsCount: '{n}대',
    airportFlightsEmpty: '현재 이 공항 반경 180km 내 수신 항공기가 없습니다.<br/>상단에서 주변 모드를 누르거나 지도를 확대해 보세요.',
    aptArrival: '도착',
    aptDeparture: '출발',
    aptFilterAll: '전체',
    aptFilterArr: '도착',
    aptFilterDep: '출발',
    aptFilterNear: '주변',

    // Watchlist & List Controls
    watchBtn: '관심 등록',
    watchingBtn: '★ 관심 등록됨',
    watchTitle: '관심 편명 목록에 고정',
    listSortNearest: '가까운 순',
    listSortAlt: '고도 높은 순',
    listSortSpeed: '속도 빠른 순',
    listSortCallsign: '편명 순',
    listAltAll: '전체 고도',
    listAltLow: '저고도 <15k',
    listAltMid: '중고도 15–28k',
    listAltHigh: '고고도 28k+',
    listAltVertical: '상승·하강',
    listWatchOnly: '★ 관심',
    listWatchOnlyTitle: '관심 등록 항공기만 보기',

    // Globe Canvas Tags
    globeLastSeen: '마지막 수신',

    // Emitter Categories
    catA1: '소형기 (Light)',
    catA2: '중소형기 (Small)',
    catA3: '대형기 (Large)',
    catA4: '대형 와류기 (High Vortex)',
    catA5: '초대형기 (Heavy)',
    catA6: '고성능기 (High Perf)',
    catA7: '헬리콥터 (Rotorcraft)',
    catB1: '글라이더',
    catB2: '기구/비행선',
    catB4: '초경량기',
    catB6: '무인기 (UAV)',

    // Unified Airport Search, Breadcrumbs & Mobile Filters
    airportSearchBadge: '공항',
    airportBoardAction: '기상 · 전광판 →',
    listAirportAndFlightsSummary: '공항 {airports}곳 · 항공기 {total}대 중 {shown}대',
    listAirportsOnlySummary: '검색된 공항 {airports}곳',
    jumpAirportTitle: '이 공항 기상 · 출도착 전광판 열기',
    backToAirport: '← {code} 공항 전광판',
    backToFlight: '← {callsign} 항공편',
    shareAirportTitle: '이 공항 전광판 공유 링크 복사',
    mobileLayersAria: '지도 레이어 및 기종 필터'
  }
};

const STORAGE_KEY = 'aeroglobe_lang';

function resolveInitialLang() {
  if (typeof window !== 'undefined') {
    try {
      const param = new URLSearchParams(window.location.search).get('lang');
      if (param === 'ko' || param === 'en') return param;
      const saved = window.localStorage?.getItem(STORAGE_KEY);
      if (saved === 'ko' || saved === 'en') return saved;
    } catch {
      // Ignore storage access restrictions
    }
  }
  return 'en'; // English default
}

let currentLang = resolveInitialLang();

export function getLang() {
  return currentLang;
}

export function setLang(lang) {
  const next = lang === 'ko' ? 'ko' : 'en';
  currentLang = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage?.setItem(STORAGE_KEY, next);
    } catch {
      // Ignore storage access restrictions
    }
  }
  return currentLang;
}

export function t(key, vars = null, lang = currentLang) {
  const dict = I18N_DICTIONARY[lang] || I18N_DICTIONARY.en;
  let str = dict[key] ?? I18N_DICTIONARY.en[key] ?? key;
  if (vars && typeof vars === 'object') {
    for (const [k, v] of Object.entries(vars)) {
      str = str.replaceAll(`{${k}}`, String(v ?? ''));
    }
  }
  return str;
}

export function formatDurationI18n(minutes, lang = currentLang) {
  if (!minutes || minutes <= 0) return '';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? t('durHm', { h, m }, lang) : t('durM', { m }, lang);
}

export function formatAgeI18n(epochSec, lang = currentLang) {
  if (!epochSec) return t('justNow', null, lang);
  const diff = Math.max(0, Math.floor(Date.now() / 1000 - epochSec));
  if (diff < 2) return t('justNow', null, lang);
  if (diff < 60) return t('secAgo', { s: diff }, lang);
  return t('minSecAgo', { m: Math.floor(diff / 60), s: diff % 60 }, lang);
}

export function applyDomTranslations(lang = currentLang) {
  if (typeof document === 'undefined') return;
  document.documentElement.lang = lang;
  document.title = t('pageTitle', null, lang);

  document.querySelectorAll('[data-i18n]').forEach((el) => {
    const key = el.getAttribute('data-i18n');
    if (key) el.textContent = t(key, null, lang);
  });
  document.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    const key = el.getAttribute('data-i18n-placeholder');
    if (key) el.setAttribute('placeholder', t(key, null, lang));
  });
  document.querySelectorAll('[data-i18n-title]').forEach((el) => {
    const key = el.getAttribute('data-i18n-title');
    if (key) el.setAttribute('title', t(key, null, lang));
  });
  document.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
    const key = el.getAttribute('data-i18n-aria-label');
    if (key) el.setAttribute('aria-label', t(key, null, lang));
  });
}
