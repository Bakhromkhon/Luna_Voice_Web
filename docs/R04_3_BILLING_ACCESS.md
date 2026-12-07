# R04.3 — где владельцу посмотреть Cloudflare billing и usage

**Цель:** получить фактические подписки, расход и доступные квоты, не создавая ресурсов и не
увеличивая расходы. Если API возвращает `403 Forbidden`, не повторяйте запросы циклом: это признак
недостаточной роли/scope или ограничения плана. Нужен один из путей ниже.

## 1. Dashboard (самый быстрый путь)

Войдите в [dash.cloudflare.com](https://dash.cloudflare.com/) под владельцем аккаунта.

| Что | Где в Dashboard | Что записать |
|---|---|---|
| Подписки и план | **Manage Account → Billing → Subscriptions** | Workers Free/Paid, сумма, дата продления |
| Счета и оплата | **Manage Account → Billing → Invoices / Payment methods** | последние счета, валюта |
| Общий расход | **Manage Account → Billing → Usage** (если доступно) | текущий период, разбивка |
| Workers | **Workers & Pages → Usage** (или Overview → Metrics) | requests, CPU time, errors |
| Workers AI | **Workers AI → Usage / Metrics** | Neurons, модели, период |
| D1 | **Storage & Databases → D1 → <database> → Metrics** | rows read/written, storage |
| R2 | **R2 → <bucket> → Metrics** | storage, Class A/B operations, egress |
| Audit/изменения | **Manage Account → Audit Log** | кто создавал ресурсы |

Прямые ссылки (подставьте account id, если Dashboard попросит):

- `https://dash.cloudflare.com/?to=/:account/billing`
- `https://dash.cloudflare.com/?to=/:account/workers-and-pages`
- `https://dash.cloudflare.com/?to=/:account/ai/workers-ai`
- `https://dash.cloudflare.com/?to=/:account/d1`
- `https://dash.cloudflare.com/?to=/:account/r2`

Сделайте скриншоты или CSV за текущий billing period. Не отправляйте токены, cookie, полные номера
карт и персональные данные в чат/репозиторий.

## 2. Read-only API token (минимальные права)

**Manage Account → Account API Tokens → Create Token → Custom token.**

Добавьте только чтение:

| Группа | Permission | Зачем |
|---|---|---|
| Account | Billing → Read | подписка, счета, usage |
| Account | Account Settings → Read | план и лимиты аккаунта |
| Account | Workers Scripts → Read | Workers/deployments |
| Account | Workers AI → Read | Neurons/usage |
| Account | D1 → Read | базы и метрики |
| Account | Workers R2 Storage → Read | buckets и метрики |
| Zone (если нужен домен) | Workers Routes → Read | routes, без изменения DNS |

**Account Resources:** только нужный аккаунт. **Zone Resources:** только нужная зона или `All zones
from account` для чтения. Не добавляйте `Edit`, `DNS: Edit`, `Workers: Edit`, `R2: Edit`.

Точные названия пунктов могут отличаться в текущем UI Cloudflare; выбирайте вариант **Read**, а не
**Edit**. Если такого permission нет в списке, значит текущая роль/план не позволяет его выдать —
используйте Dashboard или попросите владельца аккаунта.

Проверка токена:

```sh
curl -sS -H "Authorization: Bearer $CF_API_TOKEN" \
  "https://api.cloudflare.com/client/v4/user/tokens/verify"
```

Ожидается `"status": "active"`. Дальше можно запросить список D1/R2 через `wrangler`:

```sh
npx wrangler whoami
npx wrangler d1 list
npx wrangler r2 bucket list
npx wrangler deployments list
```

Billing API может оставаться недоступным даже с read-only токеном: некоторые billing endpoints
требуют роли владельца аккаунта. В этом случае используйте Dashboard, не повторяйте `403`.

## 3. Что именно нужно зафиксировать

Заполните и передайте владельцу/в проект:

```text
Billing period:
План Workers: Free / Paid ($5?) / другое
Workers: requests ____ / included ____; CPU ____; overage ____
Workers AI: Neurons ____ / included ____; модели ____; overage ____
D1: rows read ____ / written ____; storage ____; plan ____
R2: storage ____ GB-month; Class A ____; Class B ____; egress ____
Подписки/кредиты:
Дата следующего списания:
Жёсткий месячный лимит (решение владельца): $____
```

## 4. Важные ограничения

- Application quotas R04.3 (глобальные bytes/objects/operations/accounts) **не являются** budget
  guard всего Cloudflare account.
- Workers Paid `$5/month` не покрывает автоматически R2/D1/Workers AI overage и другие продукты.
- Free allowances общие для аккаунта; остаток нельзя гарантировать без фактического usage.
- Не создавайте D1/R2/Worker и не включайте STT только для проверки квот. Сначала read-only доступ.
- Не отправляйте `CF_API_TOKEN`, `CSRF_HMAC_KEY`, Telegram `initData` или bot token в Git, чат или
  скриншоты.

## 5. Если доступа нет

Достаточно, если владелец сам пришлёт:

1. скриншот **Billing → Subscriptions**;
2. скриншот **Billing → Usage** за текущий период;
3. скриншоты **Workers → Usage**, **Workers AI → Usage**, **D1 → Metrics**, **R2 → Metrics**;
4. письменное решение о максимальном месячном бюджете и разрешённых продуктах.

До этого R04.3 остаётся undeployed; provisioning и STT заблокированы.
