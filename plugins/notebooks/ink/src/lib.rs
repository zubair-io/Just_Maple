//! The ink rules every Japanese Maple page editor shares: the web and Apple page
//! editors, the reMarkable app and the desktop notes editor.
//!
//! A page keeps its ink in one ```` ```maple:ink ```` fence of JSON in its
//! Markdown (`docs/plans/memo-ink.md`). This crate reads and writes that fence
//! exactly as the web's page editor does, makes and measures canvas strokes,
//! works out their pressure outline, erases, and merges two copies of a page's
//! ink. It draws nothing: each app fills the outlines with its own renderer.
//!
//! Every element and key it does not know is kept as it was read, so a page
//! saved here reads and saves the same in every other editor.

pub mod brush;
pub mod erase;
pub mod fence;
pub mod json;
pub mod merge;
pub mod outline;
pub mod page;
pub mod stroke;
pub mod tombstones;

pub use page::{PageInk, ReadOnly};
pub use stroke::{InkBox, Point, Shape};
