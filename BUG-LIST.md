# Flowsee Studio quick test report

Date: 2026/09/25 — 1405/07/03
Site: https://studio.flowsee.ir
Environment: test build, Chrome browser, existing CEO session
Observed bundle: `assets/index-Qqn4BZ7f.js`

## Result

15 main pages were checked: 12 rendered and 3 went white with JavaScript errors. Opening 11 forms or dialogs was also checked. In the "New Goal" form, the default year was wrong.

At the user's request, nothing was created, edited or deleted; no form was submitted, no invitation sent and no setting saved. Opening a page or form does not confirm that storage works.

## Reproducible issues

### 1. Accounting does not open — high priority

- Path: `/accounting`
- Reproduce: with the CEO session, open the Accounting page.
- Expected: Accounting and its controls are displayed.
- Observed: blank page with the following Console error.

```text
ReferenceError: Cannot access 'Y' before initialization
at Wke (https://studio.flowsee.ir/assets/index-Qqn4BZ7f.js:904:34049)
2026-09-25T16:34:56.756Z
```

This error is caused by using a variable before it is initialized; to find the underlying variable and fix location, the page code or source map must be inspected. `Y` is the name in the minified bundle.

### 2. Reports does not open — high priority

- Path: `/reports`
- Reproduce: open the "Reports" page; this page is different from "Work Report".
- Observed: blank page with the following error.

```text
ReferenceError: X is not defined
at Gke (https://studio.flowsee.ir/assets/index-Qqn4BZ7f.js:904:56996)
2026-09-25T16:35:27.936Z
```

The undefined reference must be checked in the source code. From this message alone it cannot be concluded that X is necessarily an icon.

### 3. Employees does not open — high priority

- Path: `/employees`
- Reproduce: open the Employees page.
- Observed: blank page with the following error.

```text
ReferenceError: useDeleteUndo is not defined
at WLe (https://studio.flowsee.ir/assets/index-Qqn4BZ7f.js:981:17425)
2026-09-25T16:38:14.377Z
```

The definition or import of `useDeleteUndo` must be checked. Until this error is fixed, the Employees page controls cannot be inspected.

### 4. New Goal default year is wrong — medium priority

- Path: `/goals`
- Reproduce: click "New Goal" and look at the year field.
- Observed: year `1404` and autumn season.
- Expected: for creating a new goal on the date of this test, the current year `1405`, or a deliberate user choice.
- Impact: a goal may accidentally be recorded in last year if the user does not notice. No real record was created.

## Page coverage

| Section | Path | Display result |
|---|---|---|
| Dashboard | `/` | Opened |
| Announcements | `/announcements` | Opened |
| Accounting | `/accounting` | Rendering-blocking error |
| Reports | `/reports` | Rendering-blocking error |
| Meetings | `/meetings` | Opened |
| Tasks | `/tasks` | Opened |
| Projects | `/projects` | Opened |
| Work Report | `/work-reports` | Opened |
| Employees | `/employees` | Rendering-blocking error |
| Sprints | `/sprints` | Opened |
| Goals | `/goals` | Opened; the form's default year is wrong |
| Leave Requests | `/leave-requests` | Opened |
| Settings | `/settings` | Opened |
| Admin Panel | `/admin` | Opened |
| My Profile | `/profile` | Opened |

Dialogs/forms opened: New Announcement, Log Meeting, New Project, New Task, Log Work Report, New Goal, Leave Request, New Sprint, Task Request, Task Templates list and New Task Template.

The Settings and Profile forms were also shown inside their pages, but saving them was not tested. Operational data was mostly empty; this limits testing of row display, details, editing, charts with data and calculations. The temporary "No employee registered" message while the project form loaded was later replaced by the user list; we did not count it as a definite bug.

## How to repeat this quick test after each fix

1. Open the site in Chrome and keep the Console section next to the page with F12. Clear previous errors so each page's error is not confused with the previous page's.

2. Open all 15 paths in the table. Watch for white pages, endless loading, error messages and missing expected controls.

3. In each section, open the New form; inspect the fields, default dates and people lists. Wait until the lists finish loading. In the no-data-change test, close forms without submitting.

4. For each issue record these four items: page URL, button or reproduction steps, expected result, actual result with the first Console error. If needed, inspect the failed request in Network; not every 401 or 403 response is necessarily a bug — it depends on login state and access limits.

5. After fixing the code errors, re-check the same paths. A successful build alone is not enough; page execution can still stop on an undefined reference. Code inspection with undefined-name diagnostics and JSX import checks complements browser testing.

## Remaining tests for the next stage

- Creating, editing and deleting data, and verifying that changes persist after refresh.
- Validation of incomplete or invalid forms.
- Staff and manager roles and access control per role.
- Filters and search with comparable data, record details and charts with data.
- Email sending, login and logout, uploads, exports and backup restore.
- Display and interaction on mobile and other browsers.

These items were not verified in the current test. First fix the three broken pages, then the goal-year error, and then test functionality with test data in an authorized environment.
