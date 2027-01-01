"""Shared hooks and CI rules. Read Git objects directly, never execute a PR's files."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys

SUBJECT = re.compile(r"(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^)]+\))?!?: \S.*")
AGENT = re.compile(
    r"\[bot\]|(?<![a-z0-9])(?:claude[ -]?code|codex|copilot|chatgpt|openai|anthropic|"
    r"cursor[ -]?agent|gemini[ -]?cli|muse[ -]?code|ai[ -]?agent)(?![a-z0-9])|"
    r"^(?:agent|bot|claude|cursor|gemini|muse|devin|qwen|gpt|ai|aider)(?:$|[+@])|\.invalid$",
    re.I,
)
SOURCE = {".ts", ".tsx", ".js", ".mjs", ".html", ".scss", ".css", ".swift", ".rs", ".py", ".sh"}


def git(*args):
    return subprocess.check_output(["git", *args]).decode("utf-8", errors="replace")


def check_identity(value):
    match = re.fullmatch(r"([^<>]+?)\s*<([^<>\s]+@[^<>\s]+)>", value.strip())
    if not match or any(AGENT.search(part.strip()) for part in match.groups()):
        raise ValueError("use a human name and email only, without agent or bot credit")


def check_message(message, identities):
    lines = message.strip().splitlines()
    if not lines or not SUBJECT.fullmatch(lines[0]):
        raise ValueError("expected a Conventional Commit subject")
    for identity in identities:
        check_identity(identity)
    for line in lines[1:]:
        key, sep, value = line.partition(":")
        key = re.sub(r"[-_\s]", "", key.lower())
        if sep and key in {"coauthoredby", "coauthor", "signedoffby", "assistedby"}:
            check_identity(value)
        if sep and key in {"claudesession", "codexsession", "generatedby", "agent"}:
            raise ValueError("remove generated-by and agent session trailers")


def check_size(path, before, after):
    if after > 600 or (after > 570 and after > before):
        raise ValueError(f"{path} has {after} lines. Split it before merging.")


def check_files(base, head):
    diff = ["diff", "--cached"] if head == "" else ["diff", base, head]
    paths = git(*diff, "--name-only", "-z", "--no-renames", "--diff-filter=AMT").split("\0")
    for path in paths:
        if Path(path).suffix not in SOURCE:
            continue
        size = len(git("show", f"{head}:{path}").splitlines())
        if size > 570:
            old = f"{base}:{path}"
            exists = subprocess.run(["git", "cat-file", "-e", old], stderr=subprocess.DEVNULL)
            check_size(path, 0 if exists.returncode else len(git("show", old).splitlines()), size)


def linked_issue(body):
    match = re.search(r"^(?:closes|fixes)[ \t]+#([1-9]\d*)[ \t]*\r?$", body or "", re.I | re.M)
    if not match:
        raise ValueError("include a standalone Closes #123 or Fixes #123 line")
    return match[1]


def ci():
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    if "pull_request" in event:
        pr = event["pull_request"]
        base, head = pr["base"]["sha"], pr["head"]["sha"]
        number = linked_issue(pr["body"])
        try:
            issue = json.loads(subprocess.check_output(
                ["gh", "api", f"repos/{os.environ['GITHUB_REPOSITORY']}/issues/{number}"]
            ))
        except subprocess.CalledProcessError as error:
            raise ValueError(f"could not verify issue #{number} in this repository") from error
        if "pull_request" in issue:
            raise ValueError("link an issue instead of a pull request")
    else:
        base, head = event["before"], event["after"]
    revisions = head if base == "0" * 40 else f"{base}..{head}"
    for sha in git("rev-list", "--reverse", revisions).splitlines():
        print("Checking", sha, flush=True)
        fields = git("show", "-s", "--format=%an <%ae>%x00%cn <%ce>%x00%B", sha).split("\0")
        check_message(fields[2], fields[:2])
        parents = git("show", "-s", "--format=%P", sha).split()
        if len(parents) > 1:
            raise ValueError("rebase the branch to remove merge commits")
        check_files(parents[0] if parents else subprocess.check_output(["git", "mktree"], input=b"").decode().strip(), sha)


def main(command, *args):
    if command == "commit":
        identities = [git("var", f"GIT_{role}_IDENT").rsplit(" ", 2)[0] for role in ("AUTHOR", "COMMITTER")]
        check_message(Path(args[0]).read_text(), identities)
    elif command == "staged":
        check_files("HEAD", "")
    elif command == "ci":
        ci()
    else:
        raise ValueError("unknown policy command")


if __name__ == "__main__":
    try:
        main(*sys.argv[1:])
    except ValueError as error:
        sys.exit(str(error))
