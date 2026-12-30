#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { packagePlugin } from './package.mjs'

const { values } = parseArgs({
  options: { 'previous-name': { type: 'string', multiple: true } },
})
await packagePlugin({ previousNames: values['previous-name'] })
