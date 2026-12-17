### Находки по приоритетам

#### P1

1. **[site/js/asset-utils.js:27-28](file:///home/itolstov/Projects/mtl/viewer/site/js/asset-utils.js#L27-L28), [45-48](file:///home/itolstov/Projects/mtl/viewer/site/js/asset-utils.js#L45-L48), [93-94](file:///home/itolstov/Projects/mtl/viewer/site/js/asset-utils.js#L93-L94), [125-128](file:///home/itolstov/Projects/mtl/viewer/site/js/asset-utils.js#L125-L128), [141-169](file:///home/itolstov/Projects/mtl/viewer/site/js/asset-utils.js#L141-L169) — Сбой Horizon при поиске пар затирает кэш пустым списком `[]` и отключает 24-часовой фолбэк**
   - **Суть:** `fetchPoolCounterAssets` и `fetchOfferCounterAssets` при `!res.ok` (HTTP 429/500/503) или сетевом исключении делают `break` и возвращают `[]` (либо неполный список при падении на 2+ странице). В результате `compute()` внутри `cachedValue` завершается без исключения.
   - **Почему проблема:** `cacheLoad` ([site/js/common.js:336-341](file:///home/itolstov/Projects/mtl/viewer/site/js/common.js#L336-L341)) не попадает в `catch`, поэтому согласованный фолбэк на «вчерашний список (до 24 ч)» (`PAIRS_MAX_AGE_MS`) вообще никогда не срабатывает. Вместо этого валидный кэш в памяти и `sessionStorage` перезаписывается пустым `[]` на 10 минут (`PAIRS_TTL_MS`), а `pair-bar.js` не показывает ошибку загрузки пар.
   - **Как чинить:** Выбрасывать ошибку при `!res.ok` (`throw new Error(...)`) и не глушить исключение `fetch` через `break`. Тогда ошибка дойдёт до `cachedValue`: при наличии записи моложе 24 ч вернётся вчерашний список, при отсутствии — ошибка дойдёт до `pair-bar.js`.

2. **[site/js/views/asset-orderbook.js:8-13](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-orderbook.js#L8-L13), [31](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-orderbook.js#L31), [147-198](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-orderbook.js#L147-L198), [222-283](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-orderbook.js#L222-L283), [788-882](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-orderbook.js#L788-L882) — Гонки при переключении пары, повторном «Обновить» и быстром возврате на страницу**
   - **Суть:** В стакане используется только булев флаг `alive` (без счётчика поколений `runId`, как в [site/js/views/asset-charts.js:41-42](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-charts.js#L41-L42)), а в `renderSwapQuotes` проверки отмены нет совсем:
     1. При быстром переключении пары `A -> B` (или двойном обновлении) более медленный ответ от пары `A` всё равно видит `alive === true` и перезаписывает стакан, графики, `#data-as-of` и `#pool-box` пары `B`.
     2. При уходе со страницы (`cleanup()` ставит `alive = false`) и быстром возврате (`init()` снова ставит `alive = true`) незавершённый запрос старого визита снова видит `alive === true`.
     3. В `renderSwapQuotes` (`790-791`, `806-813`, `844`, `874`) таблицы очищаются *до* `await Promise.all(...)`, а строки добавляются *после* без проверки актуальности — при перекрытии двух загрузок в `#swap-sell-body` и `#swap-buy-body` появляются дубли строк (16 вместо 8), а `renderAveragePrices` (`759-760`) через `document.getElementById` может перезаписать средние цены нового визита.
     4. В `finally` у `loadData` (`196`) снимается `is-loading` с `#btn-refresh`, даже если уже запущена более новая загрузка.
   - **Почему проблема:** В интерфейсе смешиваются данные разных пар или дублируются строки котировок.
   - **Как чинить:** Ввести `runId` на уровне модуля (инкремент в `init()` и в `loadData()`), проверять `isCurrent(run)` после каждого `await` (включая `loadChartJs()`, `renderPoolForPair`, `Promise.all` в `renderSwapQuotes`) и снимать `is-loading` только для актуального `run`.

3. **[site/js/pair-bar.js:126-160](file:///home/itolstov/Projects/mtl/viewer/site/js/pair-bar.js#L126-L160) — При падении `findCounterAssets` не загружается пара из `?counter=` в URL**
   - **Суть:** Чтение `?counter=` и вызов `pick()`/`show()` выполняются только в ветке `.then(...)` (`138-155`); ветка `.catch(...)` (`156-160`) только пишет ошибку в `<select>`.
   - **Почему проблема:** После исправления P1 №1 (когда `findCounterAssets` начнёт пробрасывать ошибку при упавшем `/liquidity_pools` или `/offers` и пустом 24ч-кэше) открытие URL с `?counter=...` перестанет загружать стакан из кэша `sessionStorage` или график из встроенного архива `/data/trades/`.
   - **Как чинить:** Вынести применение `?counter=` из URL в отдельную функцию и вызывать её также в `.catch(...)` (если к этому моменту пользователь ещё не выбрал пару вручную).

---

#### P2

1. **[site/js/common.js:311-317](file:///home/itolstov/Projects/mtl/viewer/site/js/common.js#L311-L317), [320-324](file:///home/itolstov/Projects/mtl/viewer/site/js/common.js#L320-L324) — `sessionStorage` не очищается от протухших записей**
   - **Суть:** `cacheWriteStorage` пишет под ключами `viewerCache:...` без удаления истёкших записей и без обработки `QuotaExceededError`.
   - **Почему проблема:** Один просмотр пары в стакане сохраняет ~10 ответов Horizon (`order_book` 200 уровней + 8 `strict-send` + `liquidity_pools` + `pairs`). После просмотра нескольких пар `sessionStorage` (~5 МБ) забивается протухшими 30–60с записями; все последующие записи молча перестают сохраняться между перезагрузками, включая 24-часовой кэш пар.
   - **Как чинить:** При `QuotaExceededError` в `cacheWriteStorage` удалять самые старые записи с префиксом `CACHE_STORAGE_PREFIX` (по `entry.time`, в идеале с учётом сохранённого `maxAgeMs` или срока давности) и повторять `setItem`.

2. **[site/js/pair-bar.js:89-92](file:///home/itolstov/Projects/mtl/viewer/site/js/pair-bar.js#L89-L92), [126-155](file:///home/itolstov/Projects/mtl/viewer/site/js/pair-bar.js#L126-L155) — Гонки `mountPairBar`: двойная загрузка при быстром ручном вводе и `replaceState` после ухода со страницы**
   - **Суть:** 1) Если пользователь ввёл пару вручную (`#btn-show`) до завершения `findCounterAssets`, сработавший позже `.then()` снова читает `?counter=` (`139`) и повторно вызывает `pick()`/`show()` -> `onChange` (на графиках это вызывает `selectPair` и сбрасывает график/текущую загрузку). 2) Если пользователь успел уйти на другой маршрут до завершения `findCounterAssets`, `.then()` не проверяет `host.isConnected`, читает `window.location.search` уже новой страницы и вызывает `history.replaceState` (`91`).
   - **Почему проблема:** Лишний сброс состояния на медленном Horizon и потенциальная перезапись URL после навигации.
   - **Как чинить:** Проверять `if (!host.isConnected) return;` в `.then()`/`.catch()`; если `current !== null`, при загрузке списка только синхронизировать `selectEl.value`, не вызывая `pick()`/`onChange()` заново.

3. **[site/js/pair-bar.js:96-108](file:///home/itolstov/Projects/mtl/viewer/site/js/pair-bar.js#L96-L108), [141-143](file:///home/itolstov/Projects/mtl/viewer/site/js/pair-bar.js#L141-L143) — Слабая валидация `CODE-ISSUER` в ручном вводе и URL**
   - **Суть:** Условие `val.includes('-')` и `val.split('-')` пропускает `EURMTL-`, `-G...` или `A-B-C` (хвост после второго `-` отбрасывается).
   - **Почему проблема:** Вместо показа `invalid-format` под полем в URL записывается невалидный `?counter=`, активируется «Поменять местами», а на Horizon уходит заведомо битый запрос (HTTP 400).
   - **Как чинить:** Использовать `lastIndexOf('-')` с проверкой непустых `code` (1–12 символов) и `issuer` (например, `/^G[A-Z2-7]{55}$/`).

4. **[site/js/views/asset-orderbook.js:147-151](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-orderbook.js#L147-L151), [192-194](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-orderbook.js#L192-L194) — При ошибке загрузки (без кэша) на экране остаётся пустой или чужой стакан**
   - **Суть:** `container.classList.remove('is-hidden')` выполняется до запроса, а в `catch` контейнер не скрывается.
   - **Почему проблема:** При первом открытии с упавшим Horizon виден пустой скелет таблиц и графиков. При переключении с пары `A` на пару `B`, если `B` не загрузилась, под заголовком и URL пары `B` остаются таблицы, графики, пул и время данных от пары `A` (и переключение шага цены/лог-шкалы перерисовывает данные `A`).
   - **Как чинить:** В `triggerLoad` при смене пары скрывать `container` (и чистить `lastBids`/`lastAsks` или скрывать `container` в `catch`, если нет актуального рендера текущей пары).

5. **[site/js/views/asset-orderbook.js:11-13](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-orderbook.js#L11-L13), [73](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-orderbook.js#L73) — `cleanup()` не уничтожает графики Chart.js**
   - **Суть:** `charts` объявлен локально в `init()`, а `cleanup()` только сбрасывает `alive`.
   - **Почему проблема:** При SPA-переходе со стакана на другую страницу (в том числе по вкладке «Графики») экземпляры Chart.js остаются с `ResizeObserver` на отсоединённых `<canvas>`.
   - **Как чинить:** Хранить активные графики на уровне модуля (как `liveCharts` в `asset-charts.js:40-49`) и уничтожать их в `cleanup()`.

6. **[site/js/views/asset-orderbook.js:749-755](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-orderbook.js#L749-L755) — Сбой `/paths/strict-send` маскируется под «Путь для свапа не найден»**
   - **Суть:** `fetchStrictSendQuote` в `catch` возвращает `null` (что UI трактует как отсутствие пути обмена), а при получении устаревшего ответа из кэша игнорирует `entry.failed`.
   - **Почему проблема:** Если `order_book` взят из кэша/отработал, а часть из 8 параллельных запросов `strict-send` получила 429/503 (при пустом кэше котировок), пользователь получает ложное сообщение «Путь для свапа не найден»; при отдаче устаревших котировок `#data-as-of` не показывает предупреждение.
   - **Как чинить:** Отделять пустой `_embedded.records` от исключения; при `entry.failed` хотя бы в одном из запросов показывать предупреждение в `#data-as-of` (или пометку ошибки вместо `swap-no-path`).

7. **[scripts/e2e/lib.mjs:72](file:///home/itolstov/Projects/mtl/viewer/scripts/e2e/lib.mjs#L72), [113](file:///home/itolstov/Projects/mtl/viewer/scripts/e2e/lib.mjs#L113) — Опция `cacheLookups: false` в `newPage` не работает**
   - **Суть:** `watch(page, sink)` (`72`) безусловно вешает `page.route(/horizon\.stellar\.org\/(liquidity_pools|offers)\?/, cacheLookups)`, а `newPage` (`113`) при `useCache === true` вешает тот же обработчик второй раз.
   - **Почему проблема:** В `asset-orderbook.e2e.mjs` сценарии `test1`–`test4` передают `{ cacheLookups: false }`, но на деле `test2`–`test4` всё равно получают ответы `liquidity_pools`/`offers` из Node-кэша `horizonCache`, а не от Horizon.
   - **Как чинить:** Убрать `page.route(...)` из `watch()` и оставить только `if (useCache)` в `newPage()`.

---

#### P3

1. **[site/js/common.js:305](file:///home/itolstov/Projects/mtl/viewer/site/js/common.js#L305), [321-323](file:///home/itolstov/Projects/mtl/viewer/site/js/common.js#L321-L323), [334](file:///home/itolstov/Projects/mtl/viewer/site/js/common.js#L334)** — Мелкие граничные случаи кэша:
   - `cacheGet` при чтении из `sessionStorage` не прогревает `cacheMemory`, из-за чего повторные вызовы в той же вкладке заново парсят JSON.
   - При `ttlMs = 0` условие `Date.now() - entry.time > maxAgeMs` возвращает кэш, если запись сделана в ту же миллисекунду (`maxAgeMs <= 0` лучше трактовать как промах).
   - `cacheLoad` при `force: true` присоединяется к уже идущему `cachePending` (включая его `maxAgeMs`).
   - `cacheReadStorage` не проверяет наличие поля `data` в распарсенном JSON.
2. **[site/js/pair-bar.js:18-21](file:///home/itolstov/Projects/mtl/viewer/site/js/pair-bar.js#L18-L21), [55](file:///home/itolstov/Projects/mtl/viewer/site/js/pair-bar.js#L55)** — Пока загружается список пар, ссылки на вкладки рендерятся без `?counter=`; если пользователь перейдёт по вкладке до ответа `findCounterAssets`, параметр `?counter=` из исходного URL потеряется.
3. **[site/js/views/asset-orderbook.js:242](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-orderbook.js#L242)** — `pools.sort(...)` мутирует массив `entry.data._embedded.records`, лежащий в `cacheMemory` (лучше `[...pools].sort(...)`).
4. **[site/js/views/asset-orderbook.js:257-278](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-orderbook.js#L257-L278)** — В `renderPoolForPair` значения `pool.id`, `baseAsset.code`, `counterAsset.code` подставляются в `content.innerHTML` без экранирования (сейчас срабатывает только при реальном ответе Horizon по этой паре, но безопаснее собирать через DOM/`textContent`).
5. **[site/lang/asset-charts.en.json:5-6](file:///home/itolstov/Projects/mtl/viewer/site/lang/asset-charts.en.json#L5-L6)** — Строки `loading-pools` / `error-loading-pools` остались как `"Loading pools..."` / `"Error loading pools"`, тогда как в `ru`/`es` и во всех локалях стакана переведены как «пары» (`pairs`).
6. **[scripts/e2e/asset-orderbook.e2e.mjs:95](file:///home/itolstov/Projects/mtl/viewer/scripts/e2e/asset-orderbook.e2e.mjs#L95), [112](file:///home/itolstov/Projects/mtl/viewer/scripts/e2e/asset-orderbook.e2e.mjs#L112), [117](file:///home/itolstov/Projects/mtl/viewer/scripts/e2e/asset-orderbook.e2e.mjs#L117), [131](file:///home/itolstov/Projects/mtl/viewer/scripts/e2e/asset-orderbook.e2e.mjs#L131)** — Проверка `s.asOf !== first.asOf` потенциально нестабильна, если два запроса уложатся в одну секунду; `s.asks >= 0` на строке `131` всегда истинно; `s.quotes === 8` в `test4` (`112`) пройдёт даже при 8 строках «Путь для свапа не найден».

---

### Что упростить

- **[site/js/asset-utils.js:15-132](file:///home/itolstov/Projects/mtl/viewer/site/js/asset-utils.js#L15-L132):** Убрать неиспользуемый параметр `limit = 200` в `fetchPoolCounterAssets` (`15`) и объединить почти идентичную пагинацию Horizon в `fetchPoolCounterAssets` и `fetchOfferCounterAssets` в одну общую функцию `fetchPagedHorizon(firstUrl, extract)` (заодно там же централизовать выброс ошибки вместо `break`).
- **[site/js/pair-bar.js:79-83](file:///home/itolstov/Projects/mtl/viewer/site/js/pair-bar.js#L79-L83), [144-155](file:///home/itolstov/Projects/mtl/viewer/site/js/pair-bar.js#L144-L155):** Поиск `<option>` по `code`/`issuer` продублирован в `pick()` и в начальной предвыборке из URL — предвыборка может сразу передавать распарсенную пару в `pick()` (или проверять совпадение один раз через общий хелпер).
- **[site/js/common.js:337-362](file:///home/itolstov/Projects/mtl/viewer/site/js/common.js#L337-L362):** Поле `cached` в возвращаемом объекте `cachedFetchJson` нигде в приложении не читается (используются только `data`, `time`, `failed`).
- **[scripts/e2e/asset-orderbook.e2e.mjs:131](file:///home/itolstov/Projects/mtl/viewer/scripts/e2e/asset-orderbook.e2e.mjs#L131):** Убрать бессмысленную проверку `s.asks >= 0`.

---

### Чего не хватает в тестах

1. **Фолбэк списка пар на 24-часовой кэш и ошибка при пустом кэше:** Эмуляция падения `/liquidity_pools` или `/offers` при тёплом `sessionStorage` (вчерашний кэш должен вернуться, список не должен затираться пустым) и при холодном кэше с `?counter=...` в URL (пара из URL всё равно должна загрузиться).
2. **Истечение границ TTL и `maxAgeMs`:** Проверка через подмену `time` в `sessionStorage`, что по прошествии 30 с обновляется только `order_book`, а `strict-send` (60 с) и `liquidity_pools` (5 мин) ещё берутся из кэша; и что по истечении 10 мин (`maxAgeMs`) при недоступном Horizon стакан показывает `#error-box` (`error-load`), а не протухшие данные.
3. **Гонки и уход со страницы на `orderbook`:** Переключение пары или клик по `#btn-show` во время загрузки списка пар / медленного `order_book`, а также уход через `#btn-back` с быстрым возвратом при удержанном запросе Horizon (аналог `test8` в `asset-charts.e2e.mjs`).
4. **Переполнение/блокировка `sessionStorage` и изоляция вкладок:** Проверка работы при переполненном или бросающем `QuotaExceededError` `sessionStorage` и проверка, что кэш одной вкладки (`context`) не утекает во вторую.
5. **Навигация браузера «Назад/Вперёд» (`popstate`) и нестандартные пары на `orderbook`:** Откат после `#btn-swap-pair`, ручной ввод пары не из выпадающего списка, невалидные форматы вроде `FOO-`, а также пара с `XLM` без пула ликвидности.

---

### Вердикт

Чинить и коммитить (обязательно исправить P1: выброс ошибок в `findCounterAssets`, защиту от гонок в `asset-orderbook.js` и загрузку `?counter=` при сбое поиска пар в `pair-bar.js`).
