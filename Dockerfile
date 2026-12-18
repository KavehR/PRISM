# PRISM in Apache with PHP: its pages, its .htaccess rules (caching, the data's headers and compression) and the
# optional scripts in api/ work as on prism.ciesm.org.
#
# Build it from a clean copy of the code, a fresh clone or the release copy (node tools/release-package.mjs ->
# dist/prism), never from a working folder holding heavy data:
#   docker build -t prism .
#   docker run -p 8080:80 prism        -> http://localhost:8080/
# The heavy data (terrain tiles, volumes, tracks) streams from prism.ciesm.org (data/home.json).
FROM php:8.3-apache-bookworm
LABEL org.opencontainers.image.title="PRISM" \
      org.opencontainers.image.description="Ocean and Earth data in one interactive 3-D view, in the web browser" \
      org.opencontainers.image.source="https://github.com/KavehR/PRISM" \
      org.opencontainers.image.url="https://prism.ciesm.org/app/" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.vendor="International Commission for the Scientific Exploration of the Mediterranean Sea (CIESM Monaco - Paris)" \
      org.opencontainers.image.authors="Kaveh Rassoulzadegan"

# .htaccess rules on, prism-app.html as the folder's page. api/publish-spinoff.php writes pages into programs/:
# closed here, as it would let anyone reaching the container write them; to open it, protect it with a password
# (Apache's AuthType Basic) in your own configuration.
RUN a2enmod headers deflate \
    && printf '%s\n' \
        '<Directory /var/www/html>' \
        '    AllowOverride All' \
        '</Directory>' \
        'DirectoryIndex prism-app.html index.html' \
        '<Files "publish-spinoff.php">' \
        '    Require all denied' \
        '</Files>' \
        > /etc/apache2/conf-available/prism.conf \
    && a2enconf prism

COPY --chown=www-data:www-data . /var/www/html/

EXPOSE 80
