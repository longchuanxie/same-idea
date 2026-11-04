/**
 * Promise 超时兜底（挂死缺陷修复的公共件）：
 * - 到点 reject（不吞底层 promise 的既有决议，迟到决议被 race 自然丢弃）
 * - settle 即清定时器（fake timers 下不留迟到触发，长挂起后回前台不会误杀健康请求）
 * 服务端/引擎网络路径的「永不决议 await」统一用它钉住上界。
 */
export function withTimeoutMs<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(message)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}
