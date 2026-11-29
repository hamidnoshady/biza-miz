---
name: workspace-operations
description: "Manage Workspace projects, tasks, documents, calendar, approvals, media, data jobs and business settings."
---

# Manage Workspace projects

Apply the [shared workflow rules](../README.md). When the connection is unverified, begin with [Bizamiz tenant setup](../bizamiz-start/SKILL.md).

## Project status and tasks

Tools to use when available: `get_workspace_dashboard`, `list_workspace_projects`, `get_workspace_project_status`, `list_workspace_tasks`, `write_project_create`, `write_task_create`, `write_task_status`.

Resolve project and assignment, review deadlines and blockers, and preview task or project writes.

## Documents and calendar

Tools to use when available: `list_workspace_documents`, `get_workspace_document`, `list_workspace_calendar`, `write_workspace_document_create`, `write_workspace_document_update`, `write_workspace_event_create`, `write_workspace_comment_add`.

Use authorized documents and events, confirm visibility and recipients, then preview changes and provide the returned record link when present.

## Approvals and contracts

Tools to use when available: `list_workspace_approvals`, `list_expiring_contracts`, `get_workspace_contract`, `write_workspace_approval_request`, `write_contract_lifecycle`.

Review the current owner, status, scope and dependencies. Treat approval decisions and contract lifecycle as separate, permissioned actions.

## Data and integration jobs

Tools to use when available: `list_data_entities`, `list_import_jobs`, `list_export_jobs`, `list_data_schedules`, `write_data_import_run`, `write_data_schedule_create`, `write_integrations_connection_test`.

Validate file origin, mapping, row count and duplicates from available inputs. Preview scheduled jobs and distinguish job creation from execution or completion.

## Business settings and team

Tools to use when available: `list_branches`, `list_team_members`, `list_devices`, `list_audit_log`, `write_branch_update`, `write_settings_business_save`.

Check existing settings, branch and role context, preview intended fields, then report the applied scope. Keep credential and access changes in the permissioned settings flow.

## Reports, knowledge and media

Tools to use when available: `list_saved_reports`, `run_report`, `write_report_saved_create`, `search_kb_articles`, `list_media_assets`, `write_media_asset_set_collection`.

Select the sanctioned report or relevant knowledge source and verify the affected record before saving a report or moving a media item.
