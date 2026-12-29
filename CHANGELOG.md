# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0/).

## [Unreleased]

## [0.5.1] - 2026-12-29

### Changed

- Split the server routes into smaller modules and extracted the metadata and SOQL controllers
- Moved cart, deploy, compare, and saved-list state into a CartController
- Developer, security, and user guides now match the current behavior

### Fixed

- Layouts, foldered reports and other components with spaces or `/` in their names can now be deleted and deployed to another org; one such name no longer rejects the whole cart
- The docs now say that aggregate queries (`GROUP BY` or `COUNT(`) are not switched to the Bulk API
- Saved shopping lists are now stored under a `mavmeta` key. Existing lists move over the first time MavMeta is opened at the host and port where they were saved; an older MavMeta build opened afterwards will not show them
- A saved list that cannot be written to browser storage is now reported in the status bar
- A blank `MAVMETA_RETRIEVE_COMPONENT_YIELD_MS` now uses the 500 ms default instead of turning the pause between retrieves off
- The auth-file write guard defaults to `warn` wherever it is installed, matching the server
- Tightened write safety checks
- Large results are now bounded in size

## [0.5.0] - 2026-12-24

### Added

- Refresh controls in Object Manager, SOQL Explorer, and LWC Playground
- A deploy whose status cannot be read now shows as **Status unknown**, with a cancel request and a link to Deployment Status, instead of as failed
- Deploys and LWC saves with an unknown outcome stay listed with their org and job ID, where they can be checked or canceled

### Changed

- Unsaved LWC edits are kept when you switch tools or orgs
- Saving several LWC files is now one deploy, so they all save or none do
- A validated result can only be deployed while the cart, action, and orgs still match what was validated
- Metadata, object, describe, and LWC lists are reloaded after authentication, re-authorization, status refresh, deploys, and LWC saves

### Fixed

- A failed deploy no longer removes items from the cart
- Temporary status-check failures no longer end a running deploy
- An LWC save whose result cannot be read is no longer reported as failed
- An LWC save that finishes after you leave the playground is applied when you return
- Object Manager, SOQL Explorer, and LWC Playground reload when a deploy changes the org they are showing
- SOQL Explorer no longer offers the previous object's fields while the next object loads
- SOQL bulk queries work with the current Salesforce library
- Late SOQL, Object Manager, and LWC responses from a previous org or selection are discarded
- Field access results are no longer cut off at 2,000 rows
- Source preview, compare, and cross-org deploy now share retrieve timeouts, and preview and compare limit concurrent retrieves

### Security

- Authentication and re-authentication reject a login URL that is not an HTTPS Salesforce host
- Patched vulnerable transitive dependencies

## [0.4.0] - 2026-12-22

### Added

- Metadata Types now show load states, with Refresh and Retry actions

### Changed

- Contributor guidelines ask people to open issues rather than pull requests

## [0.3.11] - 2026-12-15

### Changed

- Internal maintenance and tooling updates

## [0.3.10] - 2026-12-05

### Changed

- Internal maintenance and tooling updates

## [0.3.9] - 2026-12-05

### Changed

- Run the same pre-publish checks as CI and require Node.js 22.22.2 or newer

### Fixed

- Continue tracking Metadata API deploys after a cancel request and retry temporary status failures
- Compare complete metadata bundles across orgs and report missing components or retrieval errors
- Discard metadata and saved-list responses after an org switch, and invalidate cached source on refresh or deploy
- Refresh expired Salesforce sessions for REST Explorer and direct query requests
- Return up to 25 rows in SOQL previews
- Show an error in Metadata Explorer when Salesforce cannot list a metadata type, such as ContentWorkspace, instead of reporting no components
- Keep SOQL validation and previews on the API they started with when you switch between REST and Tooling
- Load metadata types for the new org when you switch orgs while Metadata Explorer is open
- Show the deploy result when one component fails with more than one error; the Result step was blank

### Security

- Apply localhost API session and method checks to matched routes
- Validate the Salesforce instance host before creating service connections

## [0.3.8] - 2026-11-23

### Changed

- Internal maintenance and tooling updates

## [0.3.7] - 2026-11-23

### Changed

- Removed a link to a private sample repository from the documentation

## [0.3.6] - 2026-11-17

### Changed

- Internal maintenance and tooling updates

## [0.3.5] - 2026-10-29

### Added

- Add `--help` and `--version` flags that print their output without starting the server

### Security

- Update dependencies to resolve critical and high-severity security alerts
- Resolve high-severity npm audit findings that were blocking CI

## [0.3.4] - 2026-06-05

### Changed

- Internal maintenance and tooling updates

## [0.3.3] - 2026-06-05

### Added

- Cart smoke-crawler coverage
- Refreshed smoke report UI

### Changed

- Improved SOQL wrapping
- Quality of life improvements to publish script

### Fixed

- Null value handling

## [0.3.2] - 2026-06-02

### Added

- LWC metadata deploy fallback

### Fixed

- Character encoding (mojibake) issues

## [0.3.1] - 2026-05-29

### Added

- Paginated object explorer with infinite scroll and server-side pagination
- Warning before losing unsaved SOQL queries when switching organizations
- Improved error messages for LWC schema references

### Changed

- Improved organization environment detection with IsSandbox support
- Enhanced dev-hub environment display in OrgDirectory
- Fixed OrgDirectory overflow handling

### Fixed

- Corrected error handling for tooling API bug

## [0.3.0] - 2026-05-25

### Added

- Improved validation messaging in SOQL Explorer with auto-dismiss
- Sortable column headers across all explorers
- Multi-area crawler workflows and documentation
- Collapsible sections in SOQL Explorer for improved organization
- Enhanced field access audit with improved error handling and empty state displays
- SOQL Explorer filter bar positioned above editor, 25-row preview, parent field flattening, and export notifications
- Field access audit modal and backend functionality

### Changed

- Enhanced sortable column styling and configuration
- Improved SOQL Explorer collapsible section styling
- Refactored custom field detection logic for field access auditing

### Fixed

- Corrected smoke crawler asset placement
- Restored object explorer type checking

## [0.2.2] - 2026-05-24

### Added

- Add SOQL explorer screenshots and update README documentation

## [0.2.1] - 2026-05-22

### Changed

- Internal maintenance and tooling updates

## [0.2.0] - 2026-05-22

### Added

- SOQL Explorer for querying Salesforce objects with searchable SObject autocomplete
- Download functionality for REST request history

### Changed

- Standardized UI design system with BEM button naming

### Fixed

- Improved Tooling API support in SOQL service

## [0.1.6] - 2026-05-21

### Changed

- Improved Create Scratch Org modal layout and spacing

### Fixed

- Fixed snapshot query API to use Rest instead of Tooling
- Fixed error handling for already-expired or deleted resources

## [0.1.5] - 2026-05-20

The first release tracked in this changelog. MavMeta is a localhost control
center for Salesforce administrators and developers that turns complex org
management and metadata operations into a fast, modern, fully local experience.

### Added

- Org management — quick-switch between production, sandbox, and scratch orgs, single-click login to any authorized org in the browser, and a guided scratch org wizard
- Metadata discovery — browse and filter components across metadata types, preview raw component XML in-app, and see who last modified each component
- Object Manager (beta) — explore standard and custom objects and inspect child metadata such as fields and validation rules
- Metadata cart workflow — stage components from multiple types into a unified cart, run bulk actions, validate and deploy destructive changes with safety checks, and compare staged items across orgs before deploying
- REST Explorer — an interactive playground for testing and exploring Salesforce APIs
- LWC Playground — experiment with and preview Lightning Web Components locally
- Dark and light themes, fast search across types, components, and objects, and a fully local runtime that keeps credentials and metadata on your machine
