// Windows 发布模式下隐藏后台命令行黑框
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

/**
 * LouisFlow 桌面端程序入口
 *
 * @author luyongqiang
 * @date 2026-12-19
 */
fn main() {
    louisflow_lib::run()
}
