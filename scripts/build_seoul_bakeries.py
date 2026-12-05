"""Build the public bakery directory from Seoul Open Data's CSV download.

Usage: python scripts/build_seoul_bakeries.py downloaded.csv
Source: https://data.seoul.go.kr/dataList/OA-16084/S/1/datasetView.do
"""
import csv
import json
import re
import sys
from datetime import date
from pathlib import Path

SOURCE = "https://data.seoul.go.kr/dataList/OA-16084/S/1/datasetView.do"
INPUT = Path(sys.argv[1]) if len(sys.argv) > 1 else None
if not INPUT or not INPUT.is_file():
    raise SystemExit("사용법: python scripts/build_seoul_bakeries.py 내려받은.csv")

seen = set()
shops = []
with INPUT.open(encoding="cp949", newline="") as handle:
    for row in csv.DictReader(handle):
        if row["영업상태코드"].strip() != "01" or row["상세영업상태명"].strip() != "영업":
            continue
        name = row["사업장명"].strip()
        address = (row["도로명주소"] or row["지번주소"]).strip()
        if not name or not address.startswith(("서울특별시", "서울시", "서울 ")):
            continue
        match = re.search(r"(?:서울특별시|서울시|서울)\s+([^\s]+구)\b", address)
        district = match.group(1) if match else "기타"
        key = (name.replace(" ", "").lower(), address.replace(" ", "").lower())
        if key in seen:
            continue
        seen.add(key)
        shops.append({"name": name, "address": address, "district": district})

shops.sort(key=lambda item: (item["district"], item["name"], item["address"]))
output = {
    "source": SOURCE,
    "snapshotDate": date.today().isoformat(),
    "description": "서울시 제과점영업 인허가 정보 중 영업 상태가 정상인 업소. 메뉴와 가격 정보는 포함하지 않음.",
    "count": len(shops),
    "shops": shops,
}
target = Path(__file__).resolve().parent.parent / "data" / "seoul-bakeries.json"
target.write_text(json.dumps(output, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
print(f"{target}: {len(shops)} shops")
