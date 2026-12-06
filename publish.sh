#!/bin/sh
# Publishes this web map folder: commits everything and force-pushes a single commit, so the repository only ever
# holds the latest map. Started by MapFrontiers after each export; you can also run it yourself.
cd "$(dirname "$0")" || exit 1
echo "==== $(date)" >> publish.log
if ! command -v git >/dev/null 2>&1; then
  echo "git was not found" >> publish.log
  exit 1
fi
git add -A >> publish.log 2>&1
if ! git remote get-url origin >/dev/null 2>&1; then
  echo "No remote repository set. In this folder run: git remote add origin https://github.com/YOU/REPO.git" >> publish.log
  exit 1
fi
if git rev-parse --verify HEAD >/dev/null 2>&1; then
  if git diff --cached --quiet; then
    # Nothing new to commit, but still push: an earlier push may have failed.
    echo "Nothing changed since the last commit." >> publish.log
  else
    git -c user.name=MapFrontiers -c user.email=webmap@localhost commit -q --amend -m "Web map" >> publish.log 2>&1
  fi
else
  git -c user.name=MapFrontiers -c user.email=webmap@localhost commit -q -m "Web map" >> publish.log 2>&1
fi
if git push -q --force origin HEAD >> publish.log 2>&1; then
  echo "Published." >> publish.log
else
  echo "Push failed: see the lines above." >> publish.log
  exit 1
fi
