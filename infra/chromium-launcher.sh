#!/bin/sh
# Keep the unprivileged namespace and Seccomp-BPF browser sandbox enabled.
exec /usr/bin/chromium --disable-setuid-sandbox "$@"
