//! 使い終えたメモリを OS に返す。
//!
//! Linux の glibc の malloc は、解放されたメモリをすぐには OS に返さず、スレッドごとの
//! 領域 (アリーナ) に取っておく。章の展開・画像の配信・本文の検索のように、大きく使っては
//! 手放す仕事の後は、使っていないのに数十 MB がアプリに残ったままになる。
//! Hayate Library の `memory.rs` と同じ考え方。

use std::time::Duration;

/// 最後の仕事からこれだけ何も無ければ、手が空いたとみなして返す。ページをめくっている間は
/// 返さない (返してもすぐまた確保する)
#[cfg_attr(not(all(target_os = "linux", target_env = "gnu")), allow(dead_code))]
const IDLE: Duration = Duration::from_secs(2);

/// 解放済みで使っていないメモリを、今 OS に返す。glibc 以外では何もしない
/// (ほかの malloc は自分で返すか、返し方が違う)
#[cfg_attr(not(all(target_os = "linux", target_env = "gnu")), allow(dead_code))]
pub fn release_freed() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        extern "C" {
            fn malloc_trim(pad: usize) -> std::os::raw::c_int;
        }
        // SAFETY: malloc_trim は引数の大きさだけを残して、すべてのアリーナの空きを
        // OS に返す。どのスレッドからいつ呼んでもよく、使用中のメモリには触れない
        unsafe {
            malloc_trim(0);
        }
    }
}

/// 大きな仕事を終えたことを知らせる。続けて知らせが来なくなってから [`IDLE`] たったら、
/// 裏のスレッドが [`release_freed`] を呼ぶ。呼ぶ側は待たない
pub fn release_when_idle() {
    #[cfg(all(target_os = "linux", target_env = "gnu"))]
    {
        use std::sync::mpsc::{self, RecvTimeoutError, Sender};
        use std::sync::{Mutex, OnceLock};

        static WORKER: OnceLock<Mutex<Sender<()>>> = OnceLock::new();
        let worker = WORKER.get_or_init(|| {
            let (sender, receiver) = mpsc::channel::<()>();
            let spawned = std::thread::Builder::new()
                .name("release-memory".into())
                .spawn(move || {
                    // 知らせが来たら、静かになるまで待ってから返す
                    while receiver.recv().is_ok() {
                        loop {
                            match receiver.recv_timeout(IDLE) {
                                Ok(()) => continue,
                                Err(RecvTimeoutError::Timeout) => break,
                                Err(RecvTimeoutError::Disconnected) => return,
                            }
                        }
                        release_freed();
                    }
                });
            if let Err(err) = spawned {
                log::warn!("Could not start the thread that releases memory: {err}");
            }
            Mutex::new(sender)
        });
        if let Ok(sender) = worker.lock() {
            // スレッドが起こせなかったときは、受け手がいないので送れないだけ
            let _ = sender.send(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asking_many_times_does_not_block_the_caller() {
        let started = std::time::Instant::now();
        for _ in 0..1000 {
            release_when_idle();
        }
        release_freed();
        assert!(started.elapsed() < IDLE, "呼ぶ側は返し終わるのを待たない");
    }
}
