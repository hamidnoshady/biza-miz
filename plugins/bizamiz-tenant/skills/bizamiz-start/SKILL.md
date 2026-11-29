---
name: bizamiz-start
description: "Connect your Bizamiz account and choose a workflow for your authorized business."
---

# Connect your Bizamiz business

1. Open the Bizamiz plugin and select **Connect**. Sign in on `https://app.bizamiz.ir` with your Bizamiz account. Passcodes and passwords belong on the Bizamiz sign-in screen.
2. If Bizamiz offers multiple businesses, pick the one you intend to connect. Check its name on the consent screen. The business owner chooses app and branch access. Start with read access for a report or diagnostics. Management actions require explicit write access and follow Bizamiz approval rules.
3. Verify the business using `describe_app` if exposed. Check the returned enabled apps and branches, then use the relevant workflow. If the business is different, reconnect and authorize the intended business before looking up records or making changes.
4. Manage or revoke the ChatGPT connection from Bizamiz Settings → Connections → MCP. To use a different business, reconnect through Bizamiz and consent for that business.

## Example requests

- «وضعیت همگام‌سازی ووکامرس را بررسی کن و موارد ناموفق را نشان بده.»
- «محصول موردنظر را در سایت پیدا کن و پیش‌نویس تغییر قیمت را نشان بده.»
- «خلاصهٔ فروش امروز و کالاهای رو به اتمام این شعبه را نشان بده.»
- «برای پیگیری سرنخ‌های این هفته برنامه آماده کن.»

Apply the [shared workflow rules](../README.md) and the relevant app skill.
