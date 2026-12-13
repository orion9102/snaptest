FROM nginx:1.27-alpine

COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY index.html style.css check-ads.js /usr/share/nginx/html/
COPY static/js/ /usr/share/nginx/html/static/js/
COPY public/ads.txt /usr/share/nginx/html/ads.txt

EXPOSE 80
