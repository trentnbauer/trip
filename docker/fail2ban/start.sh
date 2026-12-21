#!/bin/sh
set -eu
mkdir -p /run/fail2ban /fail2ban/log /fail2ban/bans
chown 1000:1000 /fail2ban/log
if [ ! -e /fail2ban/log/auth.log ]; then touch /fail2ban/log/auth.log; chown 1000:1000 /fail2ban/log/auth.log; fi
exec fail2ban-server -f -x --logtarget STDOUT start
