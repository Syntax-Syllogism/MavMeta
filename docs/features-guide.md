# MavMeta Features Guide

This guide covers the major features of MavMeta and how to use them effectively.

## Table of Contents

1. [Org Management](#org-management)
1. [Metadata Explorer](#metadata-explorer)
1. [Object Manager](#object-manager)
1. [Metadata Cart Workflow](#metadata-cart-workflow)
1. [REST Explorer](#rest-explorer)
1. [SOQL Explorer](#soql-explorer)
1. [LWC Playground](#lwc-playground)
1. [Scratch Org Management](#scratch-org-management)

---

## Org Management

Org Management is the entry point to MavMeta. It handles authentication, org switching, and basic org operations.

### Authenticating an Org

1. In the **Org Directory** auth form, keep or change the login URL:
   - `https://login.salesforce.com` for production
   - `https://test.salesforce.com` for sandbox
   - Or another HTTPS Salesforce host
1. (Optional) Set a friendly alias (e.g., "dev-sandbox", "production")
1. Click **"Auth Org"**
1. Complete the OAuth flow in your default browser
1. Return to MavMeta—the org now appears in the list

**Notes:**

- MavMeta reads credentials from the Salesforce CLI (`~/.sf` / `~/.sfdx`)
- No passwords are stored by MavMeta
- Tokens are refreshed automatically

### Quick-Switching Between Orgs

1. Choose an org in the header selector, or open the org's **Actions** menu and choose **Use in MavMeta**
1. If a cart is staged, MavMeta prompts to confirm the switch (protection against accidental deploys)
1. The active org appears highlighted and is used for all subsequent operations

### Opening an Org in Your Browser

1. Click the org's alias or username, or choose **Open Org** from its **Actions** menu
1. The org opens in your default browser, logged in

### Setting an Org Alias

1. Open the org's **Actions** menu
1. Select **"Set Alias"**
1. Enter a memorable name (e.g., "staging", "uat-box")
1. Aliases appear in the org list and in deployment confirmations

### Refreshing Org Status

1. Open the org's **Actions** menu and choose **Refresh Status** to refresh its Salesforce auth and org info:
   - Environment (production, sandbox, Dev Hub, or scratch)
   - Auth status (connected or expired)
   - Scratch org trial expiration date

The environment and trial-date lookup is cached for up to 5 minutes.

Refreshing, authenticating, or re-authorizing an org also discards the cached
metadata, object, describe, and LWC bundle lists for that org.

### Deleting/Logging Out

- Choose **Logout** in the org's **Actions** menu to remove the org's local Salesforce CLI authentication (this is not only a MavMeta list change)
- For scratch orgs, choose **Delete** in the **Actions** menu to delete the org in the Dev Hub

---

## Metadata Explorer

The Metadata Explorer lets you browse, search, and inspect all metadata components in an org.

### Browsing Metadata Types

1. Open the **Metadata Explorer** (usually the main right panel)
1. The left sidebar shows all metadata types (ApexClass, CustomObject, Page, etc.)
1. Click a type to list its components

The Metadata Types panel has three states:

- **Discovering:** MavMeta is reading the org's Metadata API describe results.
- **Error:** Salesforce could not list the types. The panel shows the error with a **Retry** button. Failed loads are not cached.
- **List:** the type list. Types are cached per org, so returning to the explorer reuses them.

Click **Refresh** in the panel header to reload the types from the org at any time. Switching orgs while Metadata Explorer is open reloads the types for the new org; late responses from the previous org are discarded.

### Filtering by Type

1. Type in the **search** field at the top of the type list
1. The list filters as you type (e.g., "Apex" → ApexClass, ApexPage, ApexTrigger)

### Searching for Components

1. After selecting a metadata type, type in the **component search** field
1. Results filter in real time
1. Search matches component name, label, developer name, file path, folder, parent, and namespace

### Viewing Component Details

Click any component to see:

- **Type and Full Name:** The metadata type and internal component identifier
- **Label and Developer Name**
- **Group:** Parent, folder, namespace, or Ungrouped
- **Metadata ID and Manageable State**
- **Last Modified By and Last Modified Date**
- **Raw JSON** and **View Source** sections

### Viewing Raw XML

Expand **"View Source"** in the component inspector to see the raw XML metadata:

```xml
<?xml version="1.0" encoding="UTF-8"?>
<ApexClass xmlns="http://soap.sforce.com/2006/04/metadata">
  <apiVersion>60.0</apiVersion>
  <status>Active</status>
</ApexClass>
```

This is helpful for:

- Understanding metadata structure
- Copying exact metadata definitions
- Checking API versions and settings

### Adding to Cart

1. Click **Stage** next to a component, or use its checkbox
1. Use the header checkbox to stage or unstage all visible components (or all in a group)
1. Staged components are ready for cart actions (delete, deploy, compare)

### Grouped vs Flat View

- Types with folders (`inFolder: true`) are shown as collapsible groups by parent or folder
- Groups start collapsed; click a group header to expand it
- Other types are shown as a flat component list

---

## Object Manager

The Object Manager provides a high-performance browser for standard and custom objects.

### Listing All Objects

1. Open the **Object Manager**
1. Objects load in pages of 200 as you scroll
1. Columns show:
   - **Label:** Display name in the UI
   - **API Name:** Used in code (e.g., `Account`, `MyCustom__c`)
1. The selected object header shows its type (Standard, Custom, Custom Metadata, and so on)

### Searching Objects

1. Type in the **search** field
1. Results filter by API name or label
1. Useful for finding custom objects quickly

Object lists and details are cached per org. Click **Refresh** to read them from
the org again.

### Viewing Object Details

Click an object to browse its child metadata categories:

- **Fields & Relationships:** Custom field definitions
- **Validation Rules**, **Record Types**, **Field Sets**, **List Views**
- **Compact Layouts**, **Buttons, Links & Actions**, **Business Processes**, and **Sharing Reasons**

### Exploring Field-Level Access

Open **Who Has Access?** for a custom field to see:

- Every active user's access level (Edit, Read, or None (Muted))
- Whether access comes from a profile, permission set, or permission set group
- Summary counts and a CSV export of the visible rows

---

## Metadata Cart Workflow

The Metadata Cart is the heart of MavMeta's bulk operations. It lets you stage components and perform batch deploys.

### Building a Cart

1. Browse the **Metadata Explorer** or **Object Manager**
1. Click **Stage** on any component you want to modify, delete, or compare
1. The **Metadata Cart** button shows the staged count for the active org
1. Click **Metadata Cart** to review staged items
1. Staged items are kept per org and restored after a page reload

### Reviewing Staged Items

The cart displays:

- Metadata type
- Full name
- A list of all components ready for action

### Removing Items

Click the remove button next to an item in the staged list.

### Clearing the Cart

Click **"Clear All"** to remove all staged items at once.

### Saved Lists

In the cart list step, enter a name and click **Save** to store the staged set as
a saved list. Saved lists can be loaded into the cart (items are validated
against the active org and missing items are skipped), renamed, deleted, exported
as `package.xml`, or imported from a `package.xml` file.

Saved lists are kept in the browser's local storage for the MavMeta origin (host
and port), so they are not shared between browsers or between origins. The
packaged CLI picks a new port on each launch unless `MAVMETA_PORT` is set, so lists
saved in one launch usually do not appear in the next. Lists saved by earlier
builds move over the first time MavMeta is opened at the origin where they were
saved; see [Saved Lists Are Missing](troubleshooting.md#saved-lists-are-missing).

### Choosing an Action

After staging items, select one of these actions:

#### Delete from org

- Permanently removes the staged components from the active org
- The confirmation step lets you choose **Validate Only** or **Destructive Delete**

#### Deploy to org

- Deploys staged items from their source org to another authorized org
- Use **Validate Only** for a dry run, or **Deploy** to apply the changes

#### Compare with org

- Compares the full source of each staged item between two orgs
- Each result shows a state: `Same`, `Changed`, `MissingInTarget`, `MissingInSource`, or `Error`
- **View diff** opens an XML diff viewer for results that have source in either org
- Helps identify drift before deploying

A successful validation enables deploying that result only while the cart items,
action, source org, and target org are the ones that were validated. Changing any
of them discards the result, so validate again.

### Safety Features

**Confirmation Summary:**

- The cart confirmation step shows the source and target orgs and a preview of the staged components
- Production and Dev Hub targets are flagged as production-like

**Typed Confirmation Phrase:**

- For production-like targets, the deploy or delete action stays disabled until you type the target label (alias, or username when no alias is set) exactly
- Validate-Only operations skip this gate (lower risk)
- Other targets show the same input but do not require it

### Deployment Progress

Once deployed:

1. A progress bar shows deployment status
1. Real-time updates indicate components deployed, errors, etc.
1. On completion, results show:
   - Number of components deployed
   - Any component errors
   - Test run results (if applicable)

A failed deploy rolls back as a whole, so every item stays in the cart.

### Unknown Deploy Status

If status checks keep failing or the deploy outlasts MavMeta's timeout, the
result shows **Status unknown**. This is not a failure: the deploy may still be
running or may have completed. Use **Open Deployment Status** to check the org
before retrying, or **Request Cancel** to ask Salesforce to stop the job.

If status checks failed before MavMeta learned the Salesforce job ID, the
result has no ID. That deploy is not listed below the header, and **Open
Deployment Status** cannot link to it, so check the org's Deployment Status page
in Setup. **Request Cancel** works only while the backend still holds the deploy.

Each unknown deploy or LWC save with a job ID is also listed below the header with its org and
job ID. The entry stays when you finish or clear the cart, switch org or tool,
start another deploy, or reload the page. **Check status** asks Salesforce again,
**Cancel deploy** asks it to stop the job, and **Dismiss** removes the entry once
the result is known or cannot be checked.

### Canceling a Deployment

If a deployment is in progress, click **Cancel Operation** (or press `Esc`) to request cancellation. This works on validate and deploy operations.

A cancel is a request, not an immediate stop. MavMeta keeps checking the deploy until Salesforce reports a final state, so a deploy that finished before the cancel took effect still shows its real result. If the job ID has not arrived yet, the cancel is sent as soon as it does.

---

## REST Explorer

The REST Explorer is a playground for testing Salesforce REST APIs.

### Building a Request

1. Open the **REST Explorer**
1. Select the target org
1. Choose an HTTP method: **GET**, **POST**, **PATCH**, or **DELETE**
1. Enter the API path (e.g., `/services/data/v60.0/sobjects/Account`)
1. (Optional) Add request headers
1. (Optional) Add a request body (for POST/PATCH)

### Common Patterns

**List Accounts:**

```http
GET /services/data/v60.0/sobjects/Account
```

**Get a specific record:**

```http
GET /services/data/v60.0/sobjects/Account/001xx000000001
```

**Create a record:**

```http
POST /services/data/v60.0/sobjects/Account
Content-Type: application/json

{
  "Name": "Acme Corp",
  "Industry": "Technology"
}
```

**Update a record:**

```http
PATCH /services/data/v60.0/sobjects/Account/001xx000000001
Content-Type: application/json

{
  "Industry": "Manufacturing"
}
```

### Viewing Responses

The response pane shows:

- **Status:** HTTP status code and duration
- **Body:** JSON or text response

JSON responses are formatted for readability. Mutating requests (`POST`, `PATCH`,
`DELETE`) ask for confirmation first; on a production or Dev Hub org, the
confirm button stays disabled until you type the org label (alias, or username
when no alias is set).

Request history lists recent calls with status and duration, and lets you reload
a request, download its response as JSON, or remove it.

---

## SOQL Explorer

The SOQL Explorer builds, validates, and runs SOQL queries.

### Writing a Query

1. Open the **SOQL Explorer**
1. Select the API (REST or Tooling) and an SObject
1. Pick fields, add filters, and optionally set sort and limit in the builder
1. Use **Edit as raw SOQL** to edit the generated query directly:

   ```soql
   SELECT Id, Name, Industry FROM Account WHERE Industry = 'Technology' LIMIT 10
   ```

Object and field lists are cached per org. Click **Refresh** to read them from
the org again.

### Validation and Preview

The query is validated as you edit it, and syntax errors show the line and
column. On non-production orgs, MavMeta also reloads an automatic preview of up
to 25 rows. On production orgs, click **Run preview** to load those preview rows.

### Running a Query

1. Click **Run**
1. Results appear in a table below
1. Run loads all matching rows up to 10,000; larger result sets direct you to export

### Exporting Results

1. After writing a query, click **Download CSV** or **Download JSON**
1. The file downloads automatically
1. REST exports over 10,000 rows switch to a Bulk API 2.0 query automatically,
   except aggregate queries (`GROUP BY` or `COUNT(`); Tooling exports are capped
   at 10,000 rows and single-batch
1. A bulk CSV downloads at any size: the browser saves it as it arrives, so
   check the browser's downloads for progress and failures. Converting it to
   JSON is limited to 100 MB of CSV; above that, use **Download CSV**
1. Queries that page through more than 200,000 rows stop with an error.
   Aggregate queries (`GROUP BY` or `COUNT(`) never switch to the Bulk export,
   so narrow them instead

---

## LWC Playground

The LWC Playground is an in-app editor for building and deploying Lightning Web Components.

### Listing LWC Bundles

1. Open the **LWC Playground**
1. All LWC bundles in the org are listed
1. Bundles show the developer name (and label when different) and can be filtered with the search box

### Opening a Bundle

Click a bundle to open it for editing. MavMeta loads all files from the bundle.

### Editing Files

1. Select a file (e.g., `myComponent.js`)
1. Edit the content in the code editor
1. Changes are reflected in real time

Unsaved edits are kept in memory when you switch to another tool or org, and are
restored when you come back. They are not kept after the page is reloaded or
MavMeta is closed. Opening a different bundle in the same org asks before
discarding them.

**Refresh** reloads the bundle list and the open bundle. A bundle with unsaved
edits is left as it is. That includes a file you change back while its save is
still unsettled, even though it then matches what you first loaded.

### Saving Changes

Click **Deploy to Org** to save the dirty files in the open bundle:

- **One edited file:** Uses the Salesforce Tooling API
- **Several edited files:** Uses one Metadata API deploy, so either every file is saved or none is
- **Automatic fallback:** If the bundle imports custom fields via `@salesforce/schema`, the Tooling API may fail (confirmed Salesforce bug). MavMeta automatically retries via the Metadata API, which is slower but always works.
- Saves are transparent—you don't need to worry about which API is used.
- A save in progress continues if you switch tools, and the result is applied
  when you come back.
- If the result of a save cannot be read, it shows **Save status unknown**. You
  cannot save that bundle again until the job is checked and has finished, or you
  dismiss it.
- When the check confirms the save, MavMeta reloads the files you have not edited.
  If the org also changed a file you edited, your edit is kept and the next save
  reports a conflict.

### Deploy Status and Conflicts

The bottom drawer shows deploy status:

- **Success:** duration in milliseconds
- **Compile errors:** grouped by file; select an error to jump to it
- **Unknown:** the job ID and message, with the unresolved deploy controls

**Revert** restores the open files to their loaded versions. If the org changed
after you loaded a bundle, the conflict dialog lists the files that changed and
offers **Overwrite Anyway**, **Reload from Org**, or **Cancel**. If the changed
files cannot be identified, for example after a file was deleted, the dialog
says so.

**Overwrite Anyway** skips the conflict check and saves only the files you
edited. MavMeta then reloads the files you did not edit.

On a production or Dev Hub org, type the org label (alias, or username when no
alias is set) before **Deploy to Org** or **Overwrite Anyway**. MavMeta asks
again for each save.

---

## Scratch Org Management

Scratch orgs are temporary Salesforce orgs useful for development and testing.

### Creating a Scratch Org

1. Open the **Scratch Org Wizard**
1. Select your **Dev Hub** (the org that creates scratch orgs)
1. Choose **Standard (Scratch Def)** or **Org Snapshot (Fast)**
1. Pick a template or customize edition, features, and settings
1. Set the **Alias** (e.g., "feature-x-scratch") and **Duration** (1-30 days; default 7)
1. Review or edit the generated definition JSON, then click **"Create Scratch Org"**

### Monitoring Creation

- The wizard shows creation status until the org is ready
- Most scratch orgs take 30-60 seconds
- The Close button is disabled while creation is in progress

### Using a Scratch Org

Once created:

1. The scratch org appears in the **Org Directory**
1. Use it like any other org
1. It counts against your Dev Hub's daily scratch org limit

### Deleting a Scratch Org

1. Open the org's **Actions** menu and choose **Delete**
1. Confirm the deletion
1. The org is deleted in the Dev Hub and removed from MavMeta's list

### Using Snapshots

Snapshots save a scratch org state for faster cloning:

1. Create a snapshot with the Salesforce CLI (`sf org snapshot create`)
1. Open the **Scratch Org Wizard** and select a Dev Hub that supports snapshots
1. Choose **Org Snapshot (Fast)** and select an available snapshot
1. The new scratch org clones from that snapshot

---

## Keyboard Shortcuts

| Shortcut | Action                                    |
| -------- | ----------------------------------------- |
| `Esc`    | Close modal or cancel a running operation |
| `Enter`  | Submit the focused form or select an item |

---

## Tips & Best Practices

### Org Safety

- Always use **Validate Only** before a deploy
- For production and Dev Hub targets, type the confirmation phrase carefully
- Review the cart before deploying—it's easy to delete the wrong thing

### Performance

- Use **Download CSV** or **Download JSON** for large SOQL result sets
- Filter metadata by type before searching for components
- Close unused panels to reduce memory usage

### Development Workflow

- Use a **scratch org** for feature development
- Use a **sandbox** for testing before production deploy
- Use **REST Explorer** to test APIs before writing code
- Use **SOQL Explorer** to iterate on queries before embedding in code

### Cart Organization

- Add components to cart in small batches (5-10 at a time)
- Review the cart before each action
- Clear the cart after each deploy to avoid confusion

---

## Troubleshooting

| Issue                               | Solution                                                                               |
| ----------------------------------- | -------------------------------------------------------------------------------------- |
| "Invalid Session" error             | Restart MavMeta—the session token is per-launch                                        |
| Org list is empty                   | Authenticate an org using the button                                                   |
| Metadata type not found             | The type may not exist in this org edition                                             |
| Deploy fails with permission error  | Check your org profile/permission sets for the metadata type                           |
| LWC save fails then succeeds slowly | The Tooling API failed—MavMeta automatically used Metadata API                         |
| Deploy shows "Status unknown"       | Check Deployment Status in the org before retrying                                     |
| SOQL export is slow                 | Wait for the download; large REST exports use Bulk API 2.0, aggregate queries never do |

For more help, see [Security](security.md) or [CONTRIBUTING.md](../CONTRIBUTING.md).
