---
id: 01900000-0000-7000-8000-000000000010
title: "Companies"
kind: database
parent: null
updated: 2026-12-10T10:00:00.000Z
properties:
  "Status":
    type: select
    options: ["Lead", "Won", "Lost"]
  "Revenue":
    type: number
  "Website":
    type: text
  "Contacts":
    type: relation
    target: "[People](/p/01900000-0000-7000-8000-000000000011)"
rows: 5
---
