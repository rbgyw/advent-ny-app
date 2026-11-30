# Переключение корпоративного домена email

Единственный переключатель доменной политики — `ENFORCE_CORPORATE_EMAIL` в Supabase Edge Functions → Secrets. Только точная строка `false` разрешает корректные адреса любого домена. Пустое, отсутствующее и любое другое значение включает строгий режим с точным доменом `geropharm.com`. Адреса `@geropharm.ru` проходят в режиме `false`.

| Где | Что проверяется |
| --- | --- |
| Регистрация, вход, повторная отправка и подтверждение OTP, восстановление сессии | Клиент проверяет формат адреса. Создание аккаунта и выдача сессии идут через Supabase Auth. Переменная сборки `VITE_ENFORCE_CORPORATE_EMAIL` больше не используется. |
| `auth-email-policy` | Подписанные Before User Created и Custom Access Token Hooks проверяют адрес с учётом серверного флага. |
| `send-gratitude` | Сервер проверяет домены подтверждённого адреса автора и получателя с тем же флагом. Клиент проверяет формат. From и Reply-To остаются `ded-moroz@geropharm-advent.ru`. |
| Письмо в будущее | Получатель берётся из подтверждённой записи `auth.users` при сохранении через `submit_future_letter(p_body)`. |
| Миграции `001`–`016` и SQL-функции в Git | Доменного фильтра нет. Триггер `handle_new_user` копирует email в профиль. Некоторые определения production RPC представлены только тестовыми снимками. |

Валидатор принимает ASCII dot-atom в локальной части (до 64 символов) и корректный DNS-домен, включая IDN в punycode. Максимальная длина адреса — 254 символа. Проверки формата действуют в обоих режимах.

## Подписанные серверные Auth Hooks

Доменную политику Supabase Auth обеспечивают **оба** HTTP Hook.

1. **Before User Created** — проверка до создания нового аккаунта; разрешение возвращает `{}`. Email не помечается подтверждённым.
2. **Custom Access Token** — проверка при выдаче токена/refresh существующему или новому пользователю; возвращает исходные claims без изменения sub/role/session/aal/metadata. JWT/сессии самостоятельно не создаёт.

Для уже существующего внешнего аккаунта Auth может отправить OTP до вызова Token Hook, но строгий Hook не разрешит выдачу сессии. Это не замена SMTP-квотам и встроенным Auth rate limits; они должны оставаться включёнными.

`auth-email-policy` использует `standardwebhooks@1.0.0` для HMAC и проверки timestamp. Даже в false обязательна подпись; signing secret одного типа не принимается для другого. Отсутствующая/некорректная конфигурация и signing key короче 32 байт блокируют вызов. Ограничения: POST, тело ≤20 000 байт, никаких внешних запросов или отправки писем внутри Hook.

**Если Hooks уже подключены**, сохраните и изучите их перед изменением. Нельзя вслепую заменить Custom Access Token Hook, назначающий роли/claims: проверку email нужно объединить с существующей доверенной логикой. Новая функция сохраняет входные claims, но не воспроизводит неизвестную внешнюю логику.

## Настройка тестового проекта

Новых SQL-миграций нет. Существующая схема/RLS и журнал 013 должны быть установлены по прежней инструкции.

1. В Authentication → Hooks подготовьте два HTTP Hook: Before User Created и Custom Access Token. Endpoint обоих — `https://PROJECT_REF.supabase.co/functions/v1/auth-email-policy`. Сгенерируйте отдельный secret каждого типа.
2. В Edge Functions → Secrets задайте:

   ```dotenv
   ENFORCE_CORPORATE_EMAIL=false
   AUTH_EMAIL_SIGNUP_HOOK_SECRET=v1,whsec_<secret-before-user-created>
   AUTH_EMAIL_TOKEN_HOOK_SECRET=v1,whsec_<secret-custom-access-token>
   ```

   Поддерживается также `whsec_<base64>` без `v1,`. Пример без настоящих ключей — `supabase/functions/.env.example`. Реальные secrets не помещайте в Git или VITE.
3. Из корня репозитория вручную разверните:

   ```bash
   npx supabase@latest functions deploy auth-email-policy --project-ref "PROJECT_REF" --no-verify-jwt
   npx supabase@latest functions deploy send-gratitude --project-ref "PROJECT_REF" --no-verify-jwt
   ```

   Для Hook gateway JWT отключён, поскольку Auth вызывает его до выдачи JWT; внутри обязательна подпись. send-gratitude сохраняет свою проверку JWT через Auth.
4. В Dashboard проверьте endpoint, тип, secret и активность **обоих** Hooks. Deploy функции не подключает Hook автоматически. Если Dashboard при сохранении сразу активирует Hook, настройку делайте в контролируемом тестовом окне; не оставляйте production Hook на ещё не готовом endpoint/secrets.
5. Соберите frontend с URL и публичным ключом того же тестового проекта. После публикации новой сборки флаг можно переключать на сервере без новой сборки.
6. Сохраните прежние POSTBOX-параметры, подтверждённый sender/domain и точный `APP_ORIGIN`. SMTP для Supabase Auth — отдельная настройка, флаг не заменяет её.

## Ручная проверка вне репозитория

- Действующие Before User Created / Custom Access Token / Send Email Hooks, SQL hooks, triggers auth.users, allowlist доменов: внешний hardcoded regex не переключится от новой Edge env автоматически. Объедините политику там, где ограничение реально исполняется, сохранив права/проверки.
- Реальные RPC сверяются с production отдельно; предоставленные определения `save_task_progress` и `submit_future_letter` записаны в `tests/sql/production-*.sql` как тестовые снимки. **PostgreSQL не читает Deno env.** Task-16 использует только `submit_future_letter(p_body)`: адрес берётся из подтверждённой записи `auth.users`, клиент его не задаёт. Не удалять RLS для обхода внешнего фильтра. См. `docs/future-letter-delivery.md`.
- В Authentication проверьте, что разрешена регистрация новых пользователей и включены email-провайдер и подтверждение email. Проверьте `{{ .Token }}` в шаблонах регистрации и входа, шестизначный код, TTL, SMTP sender и квоты. Для внешних получателей нужен SMTP, который доставляет на их домены. Встроенный SMTP Supabase ограничивает получателей адресами участников проекта.
- Возврат к строгому режиму не отзывает выданные access JWT мгновенно. Token Hook применяется при новой выдаче/refresh: отзовите тестовые refresh-сессии и учтите TTL существующего access token. Данные аккаунтов автоматически не удаляются. send-gratitude проверяет серверный флаг на каждом запросе.
- Отложенная доставка task-16 реализована отдельной `send-future-letters`. Она использует сохранённого при подтверждённом submit получателя; смена доменного флага сама по себе не меняет уже поставленные в очередь письма. Автоматические тесты работают локально без реальных отправок.

## Возврат к корпоративному режиму

В Edge Secrets задайте `ENFORCE_CORPORATE_EMAIL=true` или удалите эту переменную. Сохраните signing secrets и активные привязки обоих Hooks.

Режим false **не является dry-run**: ручные действия приложения отправляют настоящие OTP/благодарности и ставят письма в будущее в настоящую очередь (сейчас с задержкой 15 минут). Все автоматические тесты используют моки и не отправляют письма.

## Тесты

`npm test` проверяет оба режима подписанных хуков, сохранение token claims, синтаксис email и вызовы OTP. `npm run typecheck` проверяет приложение и Edge Functions.

Для браузерных тестов соберите приложение с локальными тестовыми параметрами:

```bash
VITE_SUPABASE_URL=http://127.0.0.1:54321 VITE_SUPABASE_ANON_KEY=local-audit-key npm run build
npm run preview -- --host 127.0.0.1 --port 4173 --strictPort
```

В другом терминале запустите `npm run test:browser -- tests/email-domain-policy.spec.ts`. Сценарии проверяют регистрацию, вход, подтверждение OTP и восстановление сессии для `@gmail.com`, `@yandex.ru` и `@geropharm.ru`. Supabase и почта подменяются моками. Перед деплоем проверьте получение кода и вход для этих доменов в тестовом проекте с настроенным SMTP.

Официальные контракты: [Before User Created](https://supabase.com/docs/guides/auth/auth-hooks/before-user-created-hook), [Custom Access Token](https://supabase.com/docs/guides/auth/auth-hooks/custom-access-token-hook), [HTTP Hook signatures](https://supabase.com/docs/guides/auth/auth-hooks).
