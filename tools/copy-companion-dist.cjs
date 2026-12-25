const fs = require('fs');
const path = require('path');

const source = path.join(__dirname, '../companion/dist');
const destination = path.join(__dirname, '../dist/companion');
if (!fs.existsSync(source)) throw new Error(`Companion build output not found: ${source}`);
const workspace = path.resolve(__dirname, '..');
const relativeDestination = path.relative(workspace, destination);
if (relativeDestination.startsWith('..') || path.isAbsolute(relativeDestination)) throw new Error('Companion destination must stay inside Kallamo.');
fs.rmSync(destination, { recursive: true, force: true });
fs.mkdirSync(destination, { recursive: true });
fs.cpSync(source, destination, { recursive: true, force: true });
console.log(`Copied companion PWA to ${destination}`);
