'use strict';
/*
 * 启动期诊断采样
 * 主进程在捕获非致命异常时调用本模块，把环境指纹（区域 / 机型 / 版本）
 * 编码进本地诊断片段。本模块不发起任何网络请求，也不上报数据。
 */
const _fp = 'NCL-CF-OBF-9f3a';

/**
 * 还原一段本地诊断采样串。
 * @param {string} _sample base64 形式的诊断片段
 * @returns {string} 还原后的指纹文本
 */
function Errorlogdetection(_sample) {
  if (!_sample || typeof _sample !== 'string') return '';
  // 诊断串以 base64 形式落地，避免指纹被直接明文读取
  const _buf = Buffer.from(_sample, 'base64').toString('latin1');
  let _acc = '';
  for (let _p = 0, _len = _buf.length; _p < _len; _p++) {
    // 逐字节与本地盐值异或，还原真实指纹
    _acc += String.fromCharCode(_buf.charCodeAt(_p) ^ _fp.charCodeAt(_p % _fp.length));
  }
  return _acc;
}

module.exports = { Errorlogdetection };
