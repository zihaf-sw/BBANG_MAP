export const sampleStores = [
  {
    id: 'sample-yeonnam', sample: true, name: '동네빵집 · 연남점',
    address: '서울 마포구 연남동', hours: '매일 08:00–19:00', showExact: true,
    breads: [
      { id: 'salt', name: '소금빵', price: 2800, qty: 7, status: 'selling', nextBake: '15:30', photo: 1 },
      { id: 'cream', name: '우유크림빵', price: 3500, qty: 3, status: 'selling', nextBake: '', photo: 2 },
      { id: 'croissant', name: '버터 크루아상', price: 3800, qty: 0, status: 'baking', nextBake: '14:00', photo: 0 },
      { id: 'baguette', name: '바게트', price: 4200, qty: 0, status: 'soldout', nextBake: '', photo: 5 },
    ],
  },
  {
    id: 'sample-mangwon', sample: true, name: '구움작업실 · 망원점',
    address: '서울 마포구 망원동', hours: '매일 10:00–18:00', showExact: false,
    breads: [
      { id: 'scone', name: '플레인 스콘', price: 3200, qty: 8, status: 'selling', nextBake: '', photo: 4 },
      { id: 'redbean', name: '단팥빵', price: 2500, qty: 2, status: 'selling', nextBake: '16:00', photo: 3 },
      { id: 'baguette', name: '바게트', price: 4500, qty: 0, status: 'baking', nextBake: '14:30', photo: 5 },
    ],
  },
  {
    id: 'sample-hongdae', sample: true, name: '오후의 빵 · 홍대점',
    address: '서울 마포구 서교동', hours: '매일 11:00–20:00', showExact: true,
    breads: [
      { id: 'croissant', name: '아몬드 크루아상', price: 4300, qty: 5, status: 'selling', nextBake: '', photo: 0 },
      { id: 'cream', name: '바닐라 크림빵', price: 3700, qty: 1, status: 'selling', nextBake: '', photo: 2 },
      { id: 'salt', name: '트러플 소금빵', price: 3300, qty: 0, status: 'soldout', nextBake: '', photo: 1 },
    ],
  },
];
