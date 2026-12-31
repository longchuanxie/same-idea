/**
 * 让出主线程一个宏任务：长同步循环（整章分页量高、整书逐节转换）分片执行时调用，
 * 让浏览器在两片之间有机会处理输入与绘制，UI 不再被整段锁死。
 *
 * 优先 MessageChannel：零延迟宏任务（setTimeout 在连续嵌套 5 层后会被钳到 4ms，
 * 2000+ 块的大章分十片量高就白等几十毫秒）；不可用时回落 setTimeout。
 */
export const yieldToMainThread = (): Promise<void> => {
  if (typeof MessageChannel === 'function') {
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        channel.port2.close();
        resolve();
      };
      channel.port2.postMessage(0);
    });
  }
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
};
