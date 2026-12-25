const os = require('os');
const path = require('path');

const appDataPath = () => process.env.APPDATA
  || (process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : path.join(os.homedir(), '.local', 'share'));

const PROFILE_NAME = 'Kallamo Companion Beta';
const dataDirectory = () => path.join(appDataPath(), PROFILE_NAME);

module.exports = { appDataPath, dataDirectory, PROFILE_NAME };
