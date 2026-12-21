FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends fail2ban \\
    && rm -rf /var/lib/apt/lists/* \\
    && rm -f /etc/fail2ban/jail.d/defaults-debian.conf
COPY trip-jail.conf /etc/fail2ban/jail.d/trip.conf
COPY trip-filter.conf /etc/fail2ban/filter.d/trip.conf
COPY trip-action.py /etc/fail2ban/action.d/trip.py
COPY start.sh /usr/local/bin/start-fail2ban
ENV TZ=Etc/UTC
ENTRYPOINT ["/bin/sh", "/usr/local/bin/start-fail2ban"]
