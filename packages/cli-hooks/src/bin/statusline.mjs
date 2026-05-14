#!/usr/bin/env node
import { runStatusline } from "../statusline.js";

process.exitCode = await runStatusline();
