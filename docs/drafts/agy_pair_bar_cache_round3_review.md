### Проверка фиксов круга 2 (регрессии)

Все три исправления после круга 2 корректны, регрессий не обнаружено:
- [common.js:311-330](file:///home/itolstov/Projects/mtl/viewer/site/js/common.js#L311-L330): `cacheEntryTime()` безопасно парсит `time` в `try/catch` (в том числе при `"null"` или невалидном JSON, возвращая `0`), и повреждённая запись в `sessionStorage` вытесняется в `cacheEvictOldest()` первой.
- [asset-charts.js:76](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-charts.js#L76): селектор `.tabs li[data-res]` надёжно изолирует вкладки таймфреймов ([asset-charts.html:19-25](file:///home/itolstov/Projects/mtl/viewer/site/pages/asset-charts.html#L19-L25)) от вкладок панели пары `#pair-tabs` ([pair-bar.js:51-58](file:///home/itolstov/Projects/mtl/viewer/site/js/pair-bar.js#L51-L58)) независимо от порядка инициализации.
- [asset-orderbook.e2e.mjs:215-228](file:///home/itolstov/Projects/mtl/viewer/scripts/e2e/asset-orderbook.e2e.mjs#L215-L228), [249-280](file:///home/itolstov/Projects/mtl/viewer/scripts/e2e/asset-orderbook.e2e.mjs#L249-L280): `test8b` проверяет реальное перекрытие двух обновлений при удержании первого `/order_book?`, а `test9a` детерминированно воспроизводит вытеснение по квоте (`15000` / `12000`).

---

### Находки по приоритетам

#### P1
Новых проблем уровня P1 не обнаружено.

#### P2
Новых проблем уровня P2 не обнаружено.

#### P3
Новых проблем уровня P3 не обнаружено.

---

### Что упростить

Новых пунктов для упрощения нет.

---

### Чего не хватает в тестах

Новых пробелов сверх уже перенесённых в backlog после круга 2 (истечение `maxAgeMs` 10 мин / 24 ч, `popstate` после «Поменять местами» и изоляция `sessionStorage` между вкладками) не выявлено. *(Мелкое наблюдение по `test8b` в [asset-orderbook.e2e.mjs:216-217](file:///home/itolstov/Projects/mtl/viewer/scripts/e2e/asset-orderbook.e2e.mjs#L216-L217): `page.waitForLoadState('networkidle')` в паре с `holdNext = true` срабатывает только потому, что сеть успевает считаться idle до старта `fetch`; при желании можно заменить на простой `page.click('#btn-refresh')` без `networkidle`.)*

---

### Вердикт

Коммитить.
