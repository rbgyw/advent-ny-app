# Нагрузочные тесты адвент-календаря

## С чего начать

На изолированном staging запустите `static`, затем `read` и `tasks` с профилем `smoke`. Сравните сборку, формы ответов и RLS с ожидаемыми. Затем проверьте `initialize` и `sessions`. После штатного открытия заданий проверьте `save`, `idempotency` и `photos`; для каждого сценария создайте свою партию аккаунтов. Начните смешанную нагрузку с `smoke` и `low`. Повышайте профиль и запускайте всплески после прохождения порогов и возврата метрик Supabase к исходному уровню.

База тестов — `fix/advent-2026-pre-release` (`567a29a`). Контракты сверены с [calendar.service.ts](../../src/services/calendar.service.ts), [auth.service.ts](../../src/services/auth.service.ts), [attachments.service.ts](../../src/services/attachments.service.ts), [staging-проверкой релиза](../../ops/advent-2026/README.md) и тестами SQL, календаря и вложений в репозитории. В штатном клиенте начальная проверка профиля пользователя идёт через Auth `getUser()`. Для проверки RLS сценарий отдельно читает `profiles`. При загрузке календаря после входа клиент вызывает `prepare_advent_calendar`, читает `user_tasks`, затем параллельно запрашивает `tasks` и `task_responses`. Повторное чтение в пределах 30 секунд обычно обслуживается из Pinia. В production даже подготовка календаря для существующего пользователя может записывать назначения, поэтому `read` этот RPC пропускает.

## Установка и изоляция

Команды выполняются в PowerShell 7 из корня репозитория. Для подготовки нужны Node.js 22+, `psql` из PostgreSQL 17 и операторский доступ к staging. k6 проверен на 1.7.1. Установка для Windows x64:

```powershell
$k6Installer = Join-Path ([System.IO.Path]::GetTempPath()) 'k6-v1.7.1-windows-amd64.msi'
Invoke-WebRequest -Uri 'https://github.com/grafana/k6/releases/download/v1.7.1/k6-v1.7.1-windows-amd64.msi' -OutFile $k6Installer
$installed = Start-Process msiexec.exe -ArgumentList @('/i', ('"' + $k6Installer + '"')) -Wait -PassThru
if ($installed.ExitCode -notin @(0, 3010)) { throw "Ошибка установки k6, код $($installed.ExitCode)" }
```

В новом окне PowerShell из корня репозитория:

```powershell
k6 version
node --version
psql --version
git switch test/load-testing
npm ci

Copy-Item tests/load/.env.example tests/load/.env.local
New-Item -ItemType Directory -Force tests/load/.local | Out-Null
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
icacls tests/load/.local /inheritance:r /grant:r "${me}:(OI)(CI)F"
if ($LASTEXITCODE -ne 0) { throw 'Не удалось закрыть доступ к каталогу credentials' }
icacls tests/load/.env.local /inheritance:r /grant:r "${me}:F"
if ($LASTEXITCODE -ne 0) { throw 'Не удалось закрыть доступ к .env.local' }
```

`tests/load/.env.local` и `tests/load/.local/` исключены из Git. Храните их на зашифрованном локальном диске вне синхронизируемых папок. В `inventory.json` лежат пароли и пары токенов, поэтому для передачи результатов берите только файлы с отчётами. Для k6 используется публичный ключ проекта и JWT обычного пользователя. Ключ администратора нужен Node-утилите для создания и удаления аккаунтов, передаётся временно через окружение и должен принадлежать тому же staging. Сам k6 отклоняет запуск с `LOAD_ADMIN_KEY` в окружении.

### Подготовка staging

1. Выделите отдельный проект Supabase и отдельный сайт SpaceWeb. Для сравнения с production используйте Pro + Micro, близкие параметры PostgREST/пула, тот же регион и схожую сетевую топологию. Разверните актуальную схему, RPC, Storage `task-attachments`, Auth Hooks и RLS по проверенному снимку **схемы** и синтетическим данным. Проверьте наличие 25 активных заданий и даты релиза. Пустой проект с применением всех файлов миграций подряд может остановиться на 016–020: в них проверяются хеши и состояние существующей базы. Используйте штатную исходную схему из инструкции релиза. [Инструкция к миграциям и проверкам](../../ops/advent-2026/README.md)
2. Сверьте оба project ref в панели Supabase. Привяжите stage-сборку только к stage API. Установите один случайный маркер на stage API и stage-сайт следующими командами. Путь `/.well-known/advent-load-staging.txt` должен отдаваться как обычный статический файл. Маркер публичный, он служит проверкой назначения, а не ключом доступа. SQL добавляет два служебных RPC только в staging. Проверка API идёт до нагрузочных запросов, а для сценариев с фронтендом проверяется также сайт.
3. Согласуйте тестовый парольный механизм на staging и разрешённые адреса вида `advent-load-<run>-<index>@geropharm.com`. Утилита создаёт подтверждённых тестовых пользователей через Auth Admin, затем получает JWT через password grant. Первый вход измеряется на отдельных аккаунтах без ранее выданной сессии. Маршруты `/otp` и `/verify`, отправка писем и реальная политика корпоративного домена в этой процедуре не задействованы. Если нужен отдельный замер OTP и SMTP, используйте почтовую песочницу и согласованный Auth-прогон в staging. Лимит Яндекс Постбокса для production — 200 писем за 24 часа. [Конфигурация корпоративной политики](../../docs/email-domain-policy.md)

```powershell
$stagingRef = Read-Host 'Project ref выделенного staging Supabase'
$productionRef = Read-Host 'Project ref production из действующей конфигурации Vite'
if ($stagingRef -notmatch '^[a-z0-9]{20}$' -or $productionRef -notmatch '^[a-z0-9]{20}$' -or $stagingRef -eq $productionRef) {
  throw 'Project ref staging и production должны быть разными'
}
$stagingUrl = "https://$stagingRef.supabase.co"
$productionUrl = "https://$productionRef.supabase.co"
$stagingWeb = Read-Host 'HTTPS origin сайта staging (без завершающего слеша)'
if ($stagingWeb -notmatch '^https://[a-z0-9.-]+$' -or $stagingWeb -match '(?i)(^https://|\.)geropharm-advent\.ru$') {
  throw 'Требуется отдельный HTTPS origin staging'
}
$publicKey = Read-Host 'Публичный publishable или anon key staging'
$marker = [guid]::NewGuid().ToString('N')
$stagingDb = "host=db.$stagingRef.supabase.co port=5432 dbname=postgres user=postgres sslmode=require"
$env:PGPASSWORD = Read-Host -MaskInput 'Пароль отдельной staging БД'
try {
  psql -X --dbname $stagingDb -c '\conninfo'
  if ($LASTEXITCODE -ne 0) { throw 'Не удалось подключиться к staging' }
  psql -X --dbname $stagingDb -v ON_ERROR_STOP=1 -f ops/advent-2026/verify-release.sql
  if ($LASTEXITCODE -ne 0) { throw 'Схема staging не прошла проверку' }
  psql -X --dbname $stagingDb -v ON_ERROR_STOP=1 -v "load_marker=$marker" -f tests/load/staging-guard.sql
  if ($LASTEXITCODE -ne 0) { throw 'Не установлен маркер staging' }
} finally {
  Remove-Item Env:PGPASSWORD -ErrorAction SilentlyContinue
}

$env:VITE_SUPABASE_URL = $stagingUrl
$env:VITE_SUPABASE_ANON_KEY = $publicKey
$env:VITE_ENFORCE_CORPORATE_EMAIL = 'true'
npm run build
if ($LASTEXITCODE -ne 0) { throw 'Сбой сборки' }
New-Item -ItemType Directory -Force dist/.well-known | Out-Null
Set-Content -LiteralPath dist/.well-known/advent-load-staging.txt -Value $marker -Encoding utf8NoBOM
$assets = node tests/load/assets.mjs splash
if ($LASTEXITCODE -ne 0) { throw 'Не собран список ресурсов SplashView' }
$calendarAssets = node tests/load/assets.mjs calendar
if ($LASTEXITCODE -ne 0) { throw 'Не собран список ресурсов CalendarView' }

@"
TARGET=staging
APP_ORIGIN=$stagingWeb
SUPABASE_ORIGIN=$stagingUrl
SUPABASE_PUBLIC_KEY=$publicKey
PRODUCTION_SUPABASE_ORIGIN=$productionUrl
STAGING_MARKER=$marker
ALLOW_TEST_PASSWORD_AUTH=1
TEST_EMAIL_DOMAIN=geropharm.com
STATIC_PATHS=$assets
STATIC_CALENDAR_PATHS=$calendarAssets
PHOTO_FILE=./.local/photo.jpg
ALLOW_PRODUCTION_READ_SMOKE=0
"@ | Set-Content -LiteralPath tests/load/.env.local -Encoding utf8NoBOM
```

Если прямой адрес БД недоступен, используйте параметры **Session pooler** из панели именно staging-проекта, включая `user=postgres.<staging-ref>`, и проверьте `\conninfo`. Просмотрите вывод `verify-release.sql`: он печатает инвентаризацию, и успешный код выхода сам по себе не подтверждает совпадение хешей, политик и дат.

Опубликуйте содержимое `dist/`, включая `.well-known/`, в корне **staging-сайта** штатной публикацией SpaceWeb. Проверьте оба адреса:

```powershell
if ((Invoke-WebRequest -MaximumRedirection 0 "$stagingWeb/.well-known/advent-load-staging.txt").Content.Trim() -ne $marker) {
  throw 'Сайт staging не подтвердил маркер'
}
if ((Invoke-RestMethod -MaximumRedirection 0 -Headers @{ apikey = $publicKey } "$stagingUrl/rest/v1/rpc/load_test_environment") -ne $marker) {
  throw 'Supabase staging не подтвердил маркер'
}
Copy-Item (Read-Host 'Путь к синтетическому JPG без персональных данных, до 5 МиБ') tests/load/.local/photo.jpg
```

Для оценки пропускной способности Storage используйте изображение, близкое по размеру к ожидаемой фотографии, например 1–2 МиБ. `assets.mjs` берёт JS, CSS, шрифты и изображения из графа импортов соответствующих маршрутов Vite. Сам k6 также извлекает из HTML entry, modulepreload, CSS, preload шрифта, favicon и загрузчик. Для теста конкретной ширины экрана замените `STATIC_CALENDAR_PATHS` на список критических путей из Network браузера для той же сборки. k6 HTTP не запускает JavaScript и не измеряет отрисовку Vue, декодирование картинок или браузерный кэш.

### Команды для запуска

В одной PowerShell-сессии определите функции. Каждая партия имеет новый `RUN_ID`, каталог отчётов и отдельное множество аккаунтов. После первого входа `first` и после инициализации `fresh` считаются использованными. После `save`, `idempotency` или `mixed` для повторного сценария записи создайте новую партию. `photos` создаёт одно вложение на пользователя, поэтому повтор также требует новой партии. Для повторного `sessions` получите свежие токены командой `Invoke-LoadFixture renew ready`. Читающие прогоны могут разделять готовую партию.

```powershell
function Set-LoadRun {
  param([string]$RunId = ('lt' + [guid]::NewGuid().ToString('N').Substring(0, 14)))
  if ($RunId -notmatch '^[a-z0-9]{8,24}$') { throw 'Недопустимый RUN_ID' }
  $script:loadRun = $RunId
  $script:loadFolder = Join-Path 'tests/load/.local' $RunId
  New-Item -ItemType Directory -Force $script:loadFolder | Out-Null
  $envFile = 'tests/load/.env.local'
  $config = (Get-Content -LiteralPath $envFile | Where-Object { $_ -notmatch '^RUN_ID=' }) + "RUN_ID=$RunId"
  Set-Content -LiteralPath $envFile -Value $config -Encoding utf8NoBOM
  Write-Host "RUN_ID=$RunId"
}

function Invoke-LoadFixture {
  param(
    [Parameter(Mandatory)][string]$Action,
    [string]$Pool,
    [int]$Count
  )
  $argsForNode = @('tests/load/fixtures.mjs', $Action)
  if ($Pool) { $argsForNode += $Pool }
  if ($Count) { $argsForNode += $Count }
  try {
    if ($Action -in @('prepare', 'preview-cleanup', 'cleanup')) {
      $env:LOAD_ADMIN_KEY = Read-Host -MaskInput 'Ключ администратора staging'
    }
    node @argsForNode
    if ($LASTEXITCODE -ne 0) { throw "Ошибка подготовки или очистки, код $LASTEXITCODE" }
  } finally {
    Remove-Item Env:LOAD_ADMIN_KEY -ErrorAction SilentlyContinue
  }
}

function Invoke-AdventLoad {
  param(
    [Parameter(Mandatory)][string]$Scenario,
    [string]$Profile = 'smoke',
    [int]$VUs,
    [int]$Rate,
    [int]$Seconds,
    [switch]$Raw
  )
  if (-not $script:loadRun) { throw 'Сначала Set-LoadRun' }
  $argsForK6 = @('run', '--include-system-env-vars=false', '-e', "SCENARIO=$Scenario", '-e', "PROFILE=$Profile")
  if ($VUs)     { $argsForK6 += @('-e', "PROFILE_VUS=$VUs") }
  if ($Rate)    { $argsForK6 += @('-e', "ARRIVAL_RATE=$Rate") }
  if ($Seconds) { $argsForK6 += @('-e', "ARRIVAL_SECONDS=$Seconds") }
  if ($Raw) {
    $rawPath = Join-Path $script:loadFolder "$Scenario-$Profile.samples.json.gz"
    $argsForK6 += @('--out', "json=$rawPath")
  }
  k6 @argsForK6 tests/load/load.js
  if ($LASTEXITCODE -ne 0) { throw "k6 завершился с кодом $LASTEXITCODE, см. JSON-отчёт" }
}
```

Запуск каждого сценария с малой нагрузкой. Оставьте `seed-witness` для этапа, когда задание 02 открыто. До этого тест изоляции проверит профили и назначения, а для ответов сообщит об отсутствии положительного контроля.

```powershell
Set-LoadRun
Invoke-AdventLoad static -Raw
Invoke-LoadFixture prepare witness 2
Invoke-LoadFixture prepare ready 10
# После 2 декабря, 00:00 МСК:
# Invoke-LoadFixture seed-witness
Invoke-AdventLoad read -Raw
Invoke-AdventLoad tasks
Invoke-AdventLoad sessions

Set-LoadRun
Invoke-LoadFixture prepare witness 2
Invoke-LoadFixture prepare fresh 10
Invoke-AdventLoad initialize

# После 2 декабря, 00:00 МСК:
Set-LoadRun
Invoke-LoadFixture prepare witness 2
Invoke-LoadFixture prepare ready 10
Invoke-LoadFixture seed-witness
Invoke-AdventLoad save

Set-LoadRun
Invoke-LoadFixture prepare witness 2
Invoke-LoadFixture prepare ready 10
Invoke-LoadFixture seed-witness
Invoke-AdventLoad idempotency

# После 7 декабря, 00:00 МСК:
Set-LoadRun
Invoke-LoadFixture prepare witness 2
Invoke-LoadFixture prepare ready 10
Invoke-LoadFixture seed-witness
Invoke-AdventLoad photos

Set-LoadRun
Invoke-LoadFixture prepare witness 2
Invoke-LoadFixture prepare ready 10
Invoke-LoadFixture seed-witness
Invoke-AdventLoad mixed
```

`mixed` можно запустить раньше этих дат. Он будет выполнять только доступные действия. Для приёмки записей и фотографий проверьте реальное покрытие после открытия обоих заданий. Календарь использует дату Москвы, задание 02 служит для сохранения `{ solved: true }`, задание 07 — для загрузки отдельного фото. Сценарии не инициируют модерацию, видео-голосование, благодарности и будущие письма. Даты, доступ и завершение заданий определяются сервером.

Примеры профилей на staging для `mixed`. Аналогично передавайте профиль другим сценариям, увеличивая их собственную партию до соответствующего числа VU.

```powershell
Set-LoadRun
Invoke-LoadFixture prepare witness 2
Invoke-LoadFixture prepare ready 100
Invoke-LoadFixture seed-witness
Invoke-AdventLoad mixed -Profile low

Set-LoadRun
Invoke-LoadFixture prepare witness 2
Invoke-LoadFixture prepare ready 300
Invoke-LoadFixture seed-witness
Invoke-AdventLoad mixed -Profile medium -VUs 300

Set-LoadRun
Invoke-LoadFixture prepare witness 2
Invoke-LoadFixture prepare ready 1000
Invoke-LoadFixture seed-witness
Invoke-AdventLoad mixed -Profile high

Set-LoadRun
Invoke-LoadFixture prepare witness 2
Invoke-LoadFixture prepare ready 3000
Invoke-LoadFixture seed-witness
Invoke-AdventLoad mixed -Profile peak -VUs 3000
```

`prepare` по умолчанию ждёт 300 мс между аккаунтами, сохраняет прогресс после каждого шага и может быть вызван повторно с тем же числом. Если Auth отвечает 429, дождитесь окна лимита, задайте, например, `$env:LOAD_FIXTURE_INTERVAL_MS = '1500'`, и повторите ту же команду. Время жизни access token должно покрывать подготовку партии и длительность прогона. Перед стартом k6 требует остаток на весь прогон с запасом 30 секунд. При необходимости выполните `Invoke-LoadFixture renew all`. Подготовка и обновление пула выполняются вне замера.

Два независимых всплеска на staging. Сначала используйте сниженный темп, затем отдельные партии для полных прогонов.

```powershell
Set-LoadRun
Invoke-LoadFixture prepare witness 2
Invoke-LoadFixture prepare ready 100
Invoke-AdventLoad open-burst -Rate 5 -Seconds 20

Set-LoadRun
Invoke-LoadFixture prepare witness 2
Invoke-LoadFixture prepare first 40
Invoke-AdventLoad first-login-burst -Rate 2 -Seconds 20

Set-LoadRun
Invoke-LoadFixture prepare witness 2
Invoke-LoadFixture prepare ready 3000
Invoke-AdventLoad open-burst -Profile peak

Set-LoadRun
Invoke-LoadFixture prepare witness 2
Invoke-LoadFixture prepare first 3000
Invoke-AdventLoad first-login-burst -Profile peak
```

### Защита production

Обычная конфигурация использует loopback. Для production нужен `TARGET=production`, точный origin `https://geropharm-advent.ru`, сверенный origin Supabase и `ALLOW_PRODUCTION_READ_SMOKE=1`. Тогда доступны только `static`, `read`, `tasks` с `smoke` (до 10 VU и общий лимит 10 HTTP RPS). `read` и `tasks` требуют отдельно разрешённых заранее подготовленных тестовых сессий и два контрольных аккаунта с атрибутом `app_metadata.advent_load_run`. Production-аккаунты этот набор не создаёт. Административная утилита, изменения данных, ротация сессий и профили выше Smoke в production заблокированы. Следуйте командам запуска выше и сохраняйте встроенные пороги k6.

## Модель и целевой RPS

| Профиль | VU | Разгон и плато для повторяющихся сессий | Окно старта для действий один раз на VU |
| --- | ---: | --- | ---: |
| Smoke | 10 | 10 с + 60 с | 30 с |
| Low | 100 | 30 с + 3 мин | 60 с |
| Medium | 300, 400 или 500 | 60 с + 4 мин | 90 с |
| High | 1000 | 90 с + 5 мин | 120 с |
| Peak | 2000, 2500 или 3000 | 120 с + 5 мин | 180 с |

Medium и выше требуют staging. У повторяющихся сессий после плато идёт 15 секунд снижения, затем даётся время завершить активную итерацию. Для одноразовых действий VU случайно стартуют в указанном окне. Это сохраняет уникальность участника и не превращает завершённое задание в нагрузку только на быстрый путь повторного ответа.

Цели ниже служат для планирования, фактический темп зависит от времени HTTP, пауз и размера ресурсов. Для закрытой модели `RPS ≈ (VU / средний цикл) × запросы за цикл`. Для одноразовых действий используют `VU / окно`, для arrival-rate — заданный темп сессий. `Nₛ` и `N꜀` — число запросов холодного захода на главную и в календарь, вместе с HTML. У проверенной сборки списки дают примерно 38 и 50 запросов соответственно.

| Сценарий | Запросы и паузы | Ориентир для Peak 3000 |
| --- | --- | ---: |
| `static` | HTML и набор ресурсов с параллелизмом до 6; 20–40 с между посещениями | ≈100 посещений/с × `Nₛ` |
| `read` | Назначения, доступные задания, ответы, профиль; 20–40 с между чтениями | ≈400 API RPS |
| `initialize` | Пустой календарь, `prepare_advent_calendar`, проверка 25 назначений | ≈50 RPS, включая ≈17 инициализаций/с |
| `tasks` | Назначения, пауза 4–12 с, выборка доступных заданий, пауза 16–28 с | ≈200 RPS |
| `save` | Две проверки перед записью, RPC и два чтения сохранённого результата; 8–20 с на ответ | ≈83 RPS, включая ≈17 записей/с |
| `idempotency` | Путь сохранения и повтор RPC с тем же телом через 1–3 с, снова два чтения | ≈133 RPS, включая ≈33 вызова save RPC/с |
| `photos` | Два входных чтения, reserve, multipart POST, confirm, список готовых; 5–15 с на выбор фото | ≈100 RPS, ≈17 загрузок/с плюс выборочные RLS-проверки |
| `sessions` | `/user`, через 1–3 с refresh, `/user` с новым JWT и профиль | ≈67 RPS, включая ≈17 обновлений/с |
| `mixed` | Календарь, ≈70% открывают задание; после открытия дат участники могут сохранить ответ или фото по одному разу. Паузы между заходами 23–42 с и дополнительные паузы при действиях | При цикле около 40 с ≈380–650 API RPS, ≈15 × `N꜀` RPS на сайт |
| `open-burst` | 3000 существующих участников за 60 с, Auth user, prepare и четыре чтения. 20% также грузят холодную страницу | 50 заходов/с, ≈300 API RPS + 10 × `N꜀` RPS |
| `first-login-burst` | 3000 новых участников за 120 с, password grant, проверка пустого календаря, prepare и четыре чтения | 25 входов/с, ≈175 API RPS, включая 25 Auth grants/с |

Для `mixed` первая итерация моделирует начальную загрузку, последующие — повторные визиты. На каждом подходящем визите вероятность попытки сохранения 35%, фото — 5%, до одной попытки каждого вида на VU. Один VU гарантирует покрытие доступных действий в Smoke. Отчёт содержит их фактическое число, пропорции всей сессии могут отличаться от вероятностей одного визита.

## Отчёты и решение о повышении нагрузки

k6 печатает итог и сохраняет `tests/load/.local/<RUN_ID>/<scenario>-<profile>.summary.json`. Сохраняйте сводку и UTC-интервал прогона отдельно от credentials. `-Raw` добавляет сжатые временные ряды с именами операций. На Peak сырые данные могут занять много места, для сравнения по времени используйте наблюдение в Grafana или короткую выборку. Путь запроса с идентификаторами и тело запроса в отчёты не входят. Не включайте HTTP debug.

```powershell
Get-ChildItem tests/load/.local -Recurse -Filter '*.summary.json' | Select-Object FullName, Length
$report = Get-Content -Raw (Join-Path $loadFolder 'mixed-peak.summary.json') | ConvertFrom-Json -AsHashtable
$report.durations | ConvertTo-Json -Depth 5
$report.metrics | ConvertTo-Json -Depth 5
$report.thresholds | ConvertTo-Json -Depth 5
```

- **Приёмка.** `valid_requests ≥ 99%`, `valid_iterations ≥ 99%`, чтение API p95 < 1000 мс, `save_task_progress` p95 < 2000 мс. Смотрите также p50 и p99, `http_reqs.rate` и `successful_iterations.count`. Итоговый RPS усреднён, для сравнения пропускной способности используйте плато. У arrival-rate проверяйте нулевой `dropped_iterations` и минимум 99% успешных сессий от запланированных. Если k6 запланировал дополнительный тик ровно на границе окна, `arrival_limit_skips` учитывает его без HTTP-вызовов и без повторного использования аккаунта.
- **Остановка.** k6 прерывает прогон при нарушении порогов ошибок, таймаутов (доля ≥ 0,5%) или задержек. Для секундных и коротких прогонов пороги проверяются также при завершении. Дополнительные пороги p95 равны 3 с для статики, 2 с для Auth grants и 8 с для Storage. Лимит HTTP-запроса — 10 с для API, 30 с для Storage. Обнаружение чужого тестового объекта завершает тест сразу. Ненулевой код k6 означает, что профиль не пройден.
- **Целостность.** `lost_responses`, `duplicate_responses` и `unverified_responses` должны быть нулевыми. Чтение после первой записи проверяет ответ, состояние назначения и время завершения; повтор проверяет также неизменность ID и `updated_at`. Сопоставьте `answer_write_attempts` с `verified_responses`, в том числе после прерывания. Нулевые ошибки без попыток не подтверждают сценарий записи. Отдельно проверьте наличие действий save и photo в секции `actions` или сырых рядах.
- **Изоляция.** Сверяйте `isolation_checks` и `isolation_failures`. Два обычных пользователя дают положительный контроль и запрос от другого владельца для `profiles`, `user_tasks` и `task_responses`. Для фотографий проверяются готовая запись и доступ к объекту владельцем и посторонним тестовым аккаунтом. В отдельных фото-прогонах такие запросы идут от первых 10 VU, в смешанном — от одного. Ожидаемое отклонение попадает в счётчик HTTP-статуса, но исключается из `valid_requests`. Чтение заданий также прерывает тест, если API вернул содержимое закрытого дня.
- **Supabase.** В Reports/Observability и Log Explorer сопоставьте CPU, память, активные соединения/PostgREST pool и их ожидание, IOPS/задержку диска, размер WAL и нагрузку на реплики, если они есть. Для `prepare_advent_calendar` и `save_task_progress` сравните число вызовов, время выполнения по `pg_stat_statements` и ожидания блокировок. Для Storage смотрите операции, объём загрузок и egress. Для Auth — парольные/refresh grants, 429, задержку и ответы Custom Access Token Hook. Для сайта SpaceWeb отдельно смотрите трафик, раздачу ассетов, cache hit и 5xx.
- **Диагностика.** 429 при ровной нагрузке БД указывает на необходимость сверить лимиты Auth/API и лимиты на IP генератора. Рост p95 вместе с CPU, ожиданием пула или advisory locks связывает деградацию с БД. Рост Storage p99 при стабильных чтениях API проверьте по размеру фото, egress и каналу генератора. `dropped_iterations` при насыщенном CPU или сети генератора говорит о том, что запланированный входящий темп не подан. После падения порогов сначала разберите причину по времени и имени операции. Приоритет имеют целостность и изоляция, даже если средний RPS оказался выше цели.

## Очистка одной партии

Остановите все её прогоны. Для каждого нужного `RUN_ID` выполните команды ниже. Preview проверяет состав партии и показывает число объектов на аккаунт. Apply сверяет UUID, точный адрес и серверный атрибут партии, удаляет только точные ключи объектов этой партии через Storage API, затем удаляет подтверждённый тестовый аккаунт. Связанные данные удаляются штатными FK. При найденном вложении без имени партии очистка останавливается. Если вызов прерван, повторите его с тем же `RUN_ID`. Для файла `inventory.json.lock` после аварийного завершения удостоверьтесь, что Node-процесс завершён, затем удалите только этот файл блокировки.

```powershell
$cleanupRun = Read-Host 'Точный RUN_ID партии в текущем staging'
Set-LoadRun $cleanupRun
Invoke-LoadFixture preview-cleanup
# После сверки результата preview:
Invoke-LoadFixture cleanup $cleanupRun
```

Проверьте отчёты, затем удалите локальный inventory этой партии, оставив только нужные сводки:

```powershell
Remove-Item -LiteralPath (Join-Path $loadFolder 'inventory.json')
```

## Локальная проверка

Локальная статика использует сборку Vite и loopback. Для SQL-проверки миграций применяйте существующую изолированную модель PostgreSQL из инструкции релиза. Для полноценного локального прогона API нужен отдельный локальный Supabase с теми же RPC, политиками и Storage. Установите SQL-маркер на локальной БД и задайте `LOCAL_DB_MARKER`. Тестовый режим `LOCAL_QUICK=1` сокращает прогон до одной итерации и разрешён только на loopback. Он проверяет сценарий и контракт без замера ёмкости.

```powershell
node --check tests/load/load.js
node --check tests/load/fixtures.mjs
node --check tests/load/assets.mjs
Get-ChildItem tests/load/lib/*.js | ForEach-Object { node --check $_.FullName; if ($LASTEXITCODE -ne 0) { throw 'Синтаксис k6' } }
npm test
npm run build
# В первом окне:
npm run preview -- --host 127.0.0.1 --port 4173 --strictPort
# Во втором окне, с TARGET=local и APP_ORIGIN=http://127.0.0.1:4173:
Set-LoadRun
k6 inspect -e LOCAL_QUICK=1 -e SCENARIO=static tests/load/load.js
k6 run -e LOCAL_QUICK=1 -e SCENARIO=static tests/load/load.js
```
