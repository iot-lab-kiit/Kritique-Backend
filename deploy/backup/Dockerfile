# Backup service for the production stack (deploy/compose.production.yaml).
FROM rclone/rclone:1.71
RUN apk add --no-cache sqlite
COPY --chmod=755 kritique-backup.sh /usr/local/bin/kritique-backup
USER 1000:1000
ENTRYPOINT []
CMD ["kritique-backup", "run"]
