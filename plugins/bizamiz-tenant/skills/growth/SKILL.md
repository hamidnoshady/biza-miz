---
name: growth
description: "Plan and operate Bizamiz marketing, campaigns, templates, promotions, gift cards and loyalty."
---

# Plan and operate Bizamiz marketing

Apply the [shared workflow rules](../README.md). When the connection is unverified, begin with [Bizamiz tenant setup](../bizamiz-start/SKILL.md).

## Campaign plan and launch

Tools to use when available: `list_message_campaigns`, `list_message_templates`, `preview_customer_segment`, `write_messaging_template_save`, `write_messaging_campaign_launch`.

Draft Persian copy and check audience, consent eligibility, channel, timing and cost evidence where available. Preview message, audience and spend before launch. Preserve native send approvals.

## Campaign monitoring

Tools to use when available: `list_message_campaigns`, `write_messaging_campaign_pause`, `write_messaging_campaign_resume`.

Identify campaign, channel and current state; preview pause or resumption and report the resulting status.

## Promotion management

Tools to use when available: `list_promotions`, `write_promotion_upsert`, `write_promotion_toggle`.

Review dates, eligibility, channel, stacking and pricing rules. Explain the discount with a sample calculation before applying the reviewed terms.

## Gift cards and loyalty

Tools to use when available: `get_gift_card_status`, `write_gift_card_issue`, `write_gift_card_redeem`, `write_loyalty_program_upsert`, `write_loyalty_points_redeem`, `write_loyalty_store_credit_issue`.

Find the exact customer or card without unnecessarily echoing the code. Present value, unit, balance and expiry before a value-changing operation.
