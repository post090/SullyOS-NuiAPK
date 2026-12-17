import { describe, expect, it } from 'vitest';
import { canSendModelToWorker } from './amsgModelTarget';

const remote = 'https://amsg.example.dev';
const local = 'http://127.0.0.1:8787';

describe('canSendModelToWorker', () => {
  it.each([
    'localhost.', 'api.LOCALHOST', '127.1', '0x7f000001', '2130706433',
    '[::1]', '[::ffff:127.0.0.1]', '[0:0:0:0:0:ffff:7f00:1]',
  ])('仅回环 Worker 可以联调回环模型 %s', host => {
    const model = `http://${host}:8791/v1`;
    expect(canSendModelToWorker(model, remote)).toBe(false);
    expect(canSendModelToWorker(model, 'http://localhost.example.dev')).toBe(false);
    expect(canSendModelToWorker(model, 'http://192.168.1.5')).toBe(false);
    expect(canSendModelToWorker(model, local)).toBe(true);
    expect(canSendModelToWorker(model, 'http://[::1]:8787')).toBe(true);
  });

  it.each([
    '0.0.0.0', '10.2.3.4', '172.16.0.1', '172.31.255.255', '192.168.1.1',
    '100.64.0.1', '100.127.255.254', '169.254.1.1', '[::]', '[fc00::1]', '[fd12::2]',
    '[fe80::1]', '[febf::1]', '[::ffff:c0a8:1234]', '[::ffff:10.0.0.1]',
    'ollama', 'nas.local.', 'llm.LAN', 'node.internal', 'llm.home.arpa', 'host.docker.internal',
  ])('拒绝将非公网地址 %s 发送到远程 Worker', host => {
    expect(canSendModelToWorker(`https://${host}:9443/v1/messages`, remote)).toBe(false);
  });

  it.each([
    'api.openai.com', 'api.anthropic.com', '10.api.example.com', '127.example.dev',
    '192.168.proxy.example.com', 'local.example.com', 'fc.example.com', '172.32.0.1',
    '100.128.0.1', '[2606:4700:4700::1111]', '[::ffff:8.8.8.8]',
  ])('放行公网服务 %s', host => {
    expect(canSendModelToWorker(`http://${host}/v1`, remote)).toBe(true);
  });

  it.each(['', '/v1', 'ftp://example.com', 'not a url'])('无效模型地址 %s 不适用本机联调例外', url => {
    expect(canSendModelToWorker(url, local)).toBe(false);
  });
});
