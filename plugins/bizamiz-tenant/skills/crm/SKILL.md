---
name: crm
description: "Manage CRM customers, leads, deals, pipelines, cases, activities, segmentation and data quality."
---

# Manage CRM customers

Apply the [shared workflow rules](../README.md). When the connection is unverified, begin with [Bizamiz tenant setup](../bizamiz-start/SKILL.md).

## Customer follow-up

Tools to use when available: `find_customers`, `get_customer_profile`, `get_customer_timeline`, `list_customer_notes`, `write_crm_customer_note`, `write_crm_activity_create`.

Resolve duplicate names before accessing history. Summarize recent interactions and next actions. Preview a note or follow-up before writing it.

## Leads and deals

Tools to use when available: `list_crm_leads`, `list_crm_deals`, `list_crm_pipelines`, `write_crm_lead_save`, `write_crm_deal_save`, `write_crm_deal_move_stage`.

Identify pipeline and stage, check duplicates, preview ownership and next milestone, then report the resulting record and stage.

## Service cases and activities

Tools to use when available: `get_crm_queue`, `list_crm_cases`, `list_crm_activities`, `write_crm_case_save`, `write_crm_case_set_status`, `write_crm_activity_update`.

Prioritize cases using available status or due dates, resolve the exact case, then preview assignment, activity or state changes.

## Segments and CRM health

Tools to use when available: `get_crm_overview`, `get_crm_data_quality`, `get_at_risk_customers`, `list_customer_segments`, `preview_customer_segment`, `write_crm_segment_create`, `write_crm_segment_update`.

Review sales and engagement evidence, preview segment counts, and save reviewed criteria when permitted. Keep customer data aggregate where possible.

## CRM configuration

Tools to use when available: `list_custom_fields`, `list_crm_automations`, `write_crm_custom_field_save`, `write_crm_pipeline_update`, `write_crm_automation_toggle`.

Review current settings and affected pipeline or segment, then preview changes and any downstream effects.
