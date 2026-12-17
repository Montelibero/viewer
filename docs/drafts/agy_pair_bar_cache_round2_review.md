### Проверка фиксов круга 1 (регрессии)

Регрессий от исправлений круга 1 не обнаружено:
- [asset-utils.js](file:///home/itolstov/Projects/mtl/viewer/site/js/asset-utils.js#L14-L34): `fetchPaged()` бросает ошибку при `!res.ok` и не глушит сетевые сбои, пустой список не кэшируется при падении Horizon, 24-часовой фолбэк срабатывает.
- [asset-orderbook.js](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-orderbook.js#L8-L18), [asset-charts.js](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-charts.js#L41-L43): `runId` и `visitSeq` защищают от гонок и переключения пар в выпадающем списке; `cleanup()` уничтожает `liveCharts`; `pools` сортируется через копию `[...pools]`.
- [pair-bar.js](file:///home/itolstov/Projects/mtl/viewer/site/js/pair-bar.js#L129-L172): `applyUrlPair()` вызывается и при ошибке `findCounterAssets`, `host.isConnected` проверяется в обеих ветках, ручной выбор (`current`) не перезатирается, `<option value="">` не ломает `optionFor()`.
- [common.js](file:///home/itolstov/Projects/mtl/viewer/site/js/common.js#L311-L347): вытеснение из `sessionStorage`, прогрев `cacheMemory`, проверка `maxAgeMs > 0` и `'data' in entry` работают корректно.
- Ключи локализаций в [asset-orderbook.{ru,en,es}.json](file:///home/itolstov/Projects/mtl/viewer/site/lang/asset-orderbook.en.json) и [asset-charts.{ru,en,es}.json](file:///home/itolstov/Projects/mtl/viewer/site/lang/asset-charts.en.json) полностью совпадают.

---

### Находки по приоритетам

#### P1
Новых проблем уровня P1 не обнаружено.

#### P2
Новых проблем уровня P2 не обнаружено.

#### P3

1. **[site/js/common.js:311-322](file:///home/itolstov/Projects/mtl/viewer/site/js/common.js#L311-L322) — `cacheEvictOldest` падает на невалидном JSON в `sessionStorage`**
   - **Суть:** В `.map()` выполняется `JSON.parse(sessionStorage.getItem(k) || '{}').time` без `try/catch`.
   - **Почему проблема:** Если под префиксом `viewerCache:` попадётся повреждённая строка, `cacheEvictOldest` выбросит исключение, которое перехватит `catch (e2)` в `cacheWriteStorage` ([site/js/common.js:334-336](file:///home/itolstov/Projects/mtl/viewer/site/js/common.js#L334-L336)) — место не освободится, и кэш молча перейдёт в режим только памяти до конца сессии.
   - **Как чинить:** Вынести чтение `time` в безопасный парсер с `try/catch`, возвращающий `0` при ошибке (тогда битая запись вытеснится первой).

2. **[site/js/views/asset-charts.js:76](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-charts.js#L76), [143-164](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-charts.js#L143-L164) — Хрупкий селектор `.tabs li` для вкладок таймфрейма**
   - **Суть:** `mountPairBar` рендерит внутри `#pair-bar` собственный блок `<div class="tabs ... " id="pair-tabs">` ([site/js/pair-bar.js:51](file:///home/itolstov/Projects/mtl/viewer/site/js/pair-bar.js#L51)), а `asset-charts.js` ищет вкладки таймфреймов общим селектором `document.querySelectorAll('.tabs li')`.
   - **Почему проблема:** Сейчас код работает только потому, что строка `76` выполняется до `mountPairBar` (`143`). При перестановке инициализации клик по вкладке «Стакан» начнёт снимать `is-active` с таймфреймов и запускать `loadData('reload')` с `currentResolution = NaN`.
   - **Как чинить:** Сузить селектор до контейнера таймфреймов (например, `.tabs li[data-res]`).

3. **[scripts/e2e/asset-orderbook.e2e.mjs:217-218](file:///home/itolstov/Projects/mtl/viewer/scripts/e2e/asset-orderbook.e2e.mjs#L217-L218) — В `test8b` два «перекрывающихся» обновления на деле выполняются последовательно**
   - **Суть:** Перед вторым кликом по `#btn-refresh` стоит `await Promise.all([page.waitForLoadState('networkidle'), page.click('#btn-refresh')])`.
   - **Почему проблема:** Первый запрос успевает полностью завершиться до второго клика, поэтому сценарий не проверяет реальное перекрытие двух параллельных `renderSwapQuotes` после нажатия «Обновить».
   - **Как чинить:** Делать оба клика без ожидания `networkidle` между ними (или удерживать первый `/order_book?` через `holdNext = true`, как в `8a`/`8c`).

---

### Что упростить

- **[site/js/pair-bar.js:132-135](file:///home/itolstov/Projects/mtl/viewer/site/js/pair-bar.js#L132-L135):** Разбор `counterParam` (`XLM` / `CODE-ISSUER`) частично повторяет ветвление в `show()` ([site/js/pair-bar.js:98-105](file:///home/itolstov/Projects/mtl/viewer/site/js/pair-bar.js#L98-L105)), хотя при текущем размере это некритично. Других заметных упрощений в дельте не осталось.

---

### Чего не хватает в тестах

1. **Истечение `maxAgeMs` (10 минут на `orderbook` и 24 ч на `pairs`):** Проверить через подмену `entry.time` в `sessionStorage`, что при протухании глубже `maxAgeMs` и недоступном Horizon стакан показывает `#error-box` (`error-load`), а панель пар — ошибку загрузки, а не устаревшие данные.
2. **Реальное перекрытие двух `#btn-refresh` в `test8b`** (см. P3 №3).
3. **Навигация «Назад/Вперёд» (`popstate`) после `#btn-swap-pair` на `orderbook` и изоляция `sessionStorage` между двумя вкладками (`context`).**

---

### Вердикт

Коммитить (все P1/P2 круга 1 исправлены без регрессий; оставшиеся P3 минорны).
