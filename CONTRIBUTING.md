# Contributing to RestoreGate

Use Node.js 22 or newer. The app and tests use Node's standard library.

```sh
npm test
npm run build
npm run demo
```

Keep each change focused on one behavior. When a policy decision changes, include a synthetic plan and evidence case that shows the old and new result. Verify both a supported case and the relevant failure condition. UI changes should keep the sample scenarios, report import, keyboard controls, and narrow-screen layout usable.

Use fixtures with invented resource names and accounts. Keep raw Terraform plans, live AWS metadata, private keys, and signed operational evidence out of commits and issue attachments.

Describe the affected behavior and verification in the pull request. When the change affects adoption, update the README or pilot guide. Significant user-facing changes belong in the changelog.
