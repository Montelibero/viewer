# Ревью незакоммиченных изменений (viewer: расширенный архив графиков пары) — круг 3

## Проверка исправлений круга 2 (регрессии)

- **`formatTick` и `timeAxis` ([site/js/views/asset-charts.js:659](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-charts.js#L659), [936-949](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-charts.js#L936-L949))**:
  - На первом тике (`index === 0`) короткое замыкание не обращается к `prev` (`null`) и выводит полную дату (`utcDayWithYear` для `DAY`, `localDay` или `localDay + localTime` для внутридневных тиков).
  - При `index > 0` `ticks[index - 1].value` берётся из объектов `{ value }`, сформированных в `afterBuildTicks` ([L654](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-charts.js#L654)). Смена локального дня (`d.getDate() !== prev.getDate() || d.getMonth() !== prev.getMonth()`) корректно добавляет дату в том числе в поясах с некратным смещением (UTC+3, UTC+5:30), а смена года для `unit === DAY` выводит год только на первом тике и при его смене. Регрессий нет.
- **Вызов `fetchHorizonRange` ([site/js/views/asset-charts.js:402](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-charts.js#L402), [427](file:///home/itolstov/Projects/mtl/viewer/site/js/views/asset-charts.js#L427))**: лишний второй аргумент `now` убран, сигнатура `fetchHorizonRange(fromMs)` совпадает с вызовом. Регрессий нет.

---

## Находки по приоритетам

### P1
Новых дефектов не обнаружено.

### P2
Новых дефектов не обнаружено.

### P3
Новых дефектов не обнаружено.

---

## Что упростить

Новых пунктов в дельте нет.

## Чего не хватает в тестах

Новых пробелов сверх проверенного в кругах 1–2 нет (исправление `formatTick` уже проверено автором в `Europe/Moscow`, `Asia/Kolkata` и `UTC`).

---

## Вердикт

Коммитить.
