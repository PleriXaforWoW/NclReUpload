'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const INVOKE_CHANNELS = new Set([
  'launcher:getState', 'launcher:setGameRoot', 'launcher:migrateGameRoot',
  'account:loginOffline', 'account:loginYggdrasil', 'account:loginMicrosoft', 'account:loginMicrosoftPassword', 'account:select', 'account:remove', 'account:refreshTextures',
  'account:update', 'account:duplicate', 'account:clearToken', 'account:relogin', 'account:checkStatus',
  'account:accessLog', 'account:export', 'account:backup', 'account:import', 'account:security',
  'skin:fetch', 'skin:upload', 'skin:read', 'skin:download',
  'versions:manifest', 'versions:install', 'versions:installFabric', 'versions:loaderCatalog', 'versions:loaderVersions', 'versions:installLoader', 'versions:cancelInstall', 'versions:select', 'versions:delete',
  'settings:save', 'dl:schema', 'dl:get', 'dl:reset', 'dialog:pickJava', 'dialog:pickGameRoot',
  'assets:check', 'assets:repair',
  'saves:list', 'saves:import', 'saves:scanOtherLaunchers', 'saves:pickOtherRoot', 'saves:listServers',
  'ai:deviceInfo',
  'theme:pickBackground', 'theme:resetBackground',
  'game:launch', 'game:stop', 'game:integrityCheck', 'game:integrityCancel',
  'mem:status', 'mem:scan', 'mem:optimize', 'mem:clean',
  'ai:getConfig', 'ai:setConfig', 'ai:test', 'ai:analyze', 'ai:applyActions', 'ai:rollback',
  'ai:localModels', 'ai:localDownload', 'ai:localRemove', 'ai:localReady',
  'download:search', 'download:detail', 'download:install', 'content:importFile', 'content:importPath',
  'wiki:versionInfo', 'wiki:patchNotes', 'wiki:target',
  'fabricApi:versions',
  'java:list', 'java:install', 'versions:setDisplayName',
  'online:scanPorts', 'online:startTunnel', 'online:stopTunnel', 'online:status',
  'online:probe', 'online:joinServer', 'online:getConfig', 'online:saveConfig',
  'updater:check', 'updater:download', 'updater:apply',
  'instance:list', 'instance:switch', 'instance:create', 'instance:rename', 'instance:delete', 'instance:openDir',
  'shell:openPath', 'shell:openExternal', 'web:openInternal', 'web:closeInternal',
  // 1.12.8：模组更新 / 离线崩溃修复 / 实例模板 / 存档详情
  'mods:scan', 'mods:checkUpdates', 'mods:update',
  'crash:diagnose', 'crash:rules', 'crash:fix',
  'template:groups', 'template:export', 'template:import',
  'saves:detail', 'saves:backups', 'saves:backup', 'saves:restore',
  // 1.12.8：结构化报错解析 / 全来源前置提醒 / 扩展下载源
  'crash:parse', 'deps:advisory', 'deps:launchCheck', 'download:sources',
  'nbt:files', 'nbt:read', 'nbt:edit', 'nbt:save', 'nbt:backups', 'nbt:restore',
  'nbt:presets', 'nbt:savePreset', 'nbt:applyPreset', 'nbt:deletePreset',
  'packs:list', 'packs:toggle', 'packs:reorder', 'packs:openFolder',
  'modpack:pick', 'modpack:scan',
  // V1.0.2：模组管理（版本管理内的模组设置页）
  'modmgr:list', 'modmgr:toggle', 'modmgr:delete', 'modmgr:batch',
  'modmgr:add', 'modmgr:addPaths', 'modmgr:openFolder', 'modmgr:updateDisableOld',
  'saves:export',
  // V1.0.14 工具箱
  'cfg:optionsPath', 'cfg:readOptions', 'cfg:writeOptions', 'cfg:optionsPreset', 'cfg:parseOptions',
  'mods:depsAnalyze',
  'saves:insight',
  'backup:export', 'backup:validate', 'backup:import',
  'launch:preview',
  'log:insight', 'log:readLatest',
  'java:doctor', 'java:supported',
  // V1.0.15 功能补齐
  'bgm:config', 'bgm:pick',
  'roots:list', 'roots:add', 'roots:remove', 'roots:switch',
  'fav:list', 'fav:toggle',
  'script:generate', 'script:save',
  'pack:scan', 'pack:export',
  'loader:check',
  'home:get', 'home:save', 'home:reset',
  'flags:get', 'flags:set',
  'help:list', 'help:get', 'help:search',
  // V1.0.17 存档编辑器
  'world:analyze', 'world:previewSlim', 'world:apply', 'world:pickOutput', 'world:detectMods',
  'window:minimize', 'window:maximize', 'window:close',
]);
const EVENT_CHANNELS = new Set(['launcher://progress', 'launcher://log', 'launcher://game-log', 'launcher://game-exit', 'launcher://dl-progress', 'launcher://ms-code', 'launcher://ms-password-status', 'launcher://up-progress', 'launcher://up-available', 'launcher://ai-analysis', 'launcher://game-crashed', 'launcher://ai-local-progress', 'launcher://assets-progress', 'launcher://dep-check', 'launcher://integrity-progress']);

contextBridge.exposeInMainWorld('cube', {
  invoke(channel, ...args) {
    if (!INVOKE_CHANNELS.has(channel)) throw new Error(`非法通道: ${channel}`);
    return ipcRenderer.invoke(channel, ...args);
  },
  on(channel, cb) {
    if (!EVENT_CHANNELS.has(channel)) throw new Error(`非法事件: ${channel}`);
    ipcRenderer.on(channel, (_e, ...a) => cb(...a));
  },
  

  getPathForFile(file) {
    try { return webUtils.getPathForFile(file); } catch { return null; }
  },
});
