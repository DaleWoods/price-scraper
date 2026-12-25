#!/bin/sh
# Starts the app on a server, with Node's memory settings fitted to the server.
#
# Why not "npm start": it leaves two copies of npm idle in memory for as long
# as the app runs — about 110 MB between them, on a server that has 512 MB in
# all. This starts Node directly.
#
# Why set Node's memory at all: on a small server it decides how fast
# competitors can be read. Measured on 24 December 2026 in this app's own
# server image, held to 512 MB and a tenth of a processor (Render's free
# plan), reading saved copies of real product pages:
#
#   Node left to its own settings     54 pages a minute, 117 MB in use
#   the settings below                83 pages a minute, 265 MB in use
#
# So the speed is bought with memory — about what the two copies of npm were
# wasting.
#
# Two things make the difference. More room for short-lived memory
# (--max-semi-space-size), so a page is finished with before anything has to
# be sorted through. And the tidying done by the one thread that has the
# processor (--single-threaded-gc) rather than by helper threads that have to
# queue for a tenth of one — left alone, those helpers took 40% of the
# processor time. The heap limit (--max-old-space-size) is set lower than
# Node would choose, to pay for the extra short-lived room and still leave
# about half the server for the browser on the occasions a page needs one.
#
# The limit is also set here rather than left to Node to work out because
# Node does not always notice a container's memory: version 24 in the server
# image does, but version 22 under a plain memory limit planned for an 8 GB
# heap inside 512 MB and was killed for running out. See server/bench.
#
# The server's memory is found the same way lib/capacity.ts finds it. Keep the
# two in step.
set -e
cd "$(dirname "$0")"

megabytes=""
for file in /sys/fs/cgroup/memory.max /sys/fs/cgroup/memory/memory.limit_in_bytes; do
  [ -r "$file" ] || continue
  bytes=$(cat "$file" 2>/dev/null || true)
  case "$bytes" in
    '' | *[!0-9]*) continue ;; # "max": no limit is set here
  esac
  # Sixteen digits or more is the kernel's way of writing "no limit".
  [ "${#bytes}" -le 15 ] || continue
  [ "$bytes" -gt 0 ] || continue
  megabytes=$((bytes / 1048576))
  break
done
if [ -z "$megabytes" ]; then
  case "$APP_MEMORY_MB" in
    '' | *[!0-9]*) ;; # not set, or not a whole number
    *) if [ "$APP_MEMORY_MB" -gt 0 ]; then megabytes="$APP_MEMORY_MB"; fi ;;
  esac
fi
# On Render with no readable limit, assume the smallest plan rather than run out.
if [ -z "$megabytes" ] && [ -n "$RENDER" ]; then megabytes=512; fi

# Someone who has set the heap themselves knows what they want.
case "$NODE_OPTIONS" in
  *max-old-space-size*) megabytes="" ;;
esac

if [ -n "$megabytes" ] && [ "$megabytes" -ge 64 ]; then
  if [ "$megabytes" -lt 922 ]; then
    # A small server (under about 1 GB: Render's free and Starter plans),
    # which also has only a fraction of a processor.
    flags="--max-old-space-size=$((megabytes * 35 / 100))"
    # These two are settings of the engine inside Node and could be renamed by
    # a future version, in which case Node refuses to start at all. So they
    # are tried first, and left off if this Node does not accept them.
    tuning="--max-semi-space-size=32 --single-threaded-gc"
    # shellcheck disable=SC2086 # the settings are meant to be split into words
    if node $flags $tuning -e 0 >/dev/null 2>&1; then
      flags="$flags $tuning"
    else
      echo "[start] this Node does not accept \"$tuning\": starting without"
    fi
  else
    # A larger server has whole processors, and Node's own way of tidying
    # memory suits it. Only the limit is set: half the server.
    flags="--max-old-space-size=$((megabytes / 2))"
  fi

  echo "[start] server memory ${megabytes} MB: node $flags"
  # shellcheck disable=SC2086
  exec node $flags dist/index.js
fi

echo "[start] server memory not limited (or heap set by NODE_OPTIONS): Node left to its defaults"
exec node dist/index.js
