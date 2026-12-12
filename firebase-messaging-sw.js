/* eslint-disable no-undef */
// Service worker لتذكيرات الموبايل — بيستقبل الرسائل والتطبيق مقفول ويعرض التنبيه.
importScripts('https://www.gstatic.com/firebasejs/9.6.10/firebase-app-compat.js');
importScripts('https://www.gstatic.com/firebasejs/9.6.10/firebase-messaging-compat.js');

firebase.initializeApp({
  apiKey: "AIzaSyBCctS6DZYYdDBqA6mV-e5smTg-7d3-tEU",
  authDomain: "daily-report-7196f.firebaseapp.com",
  databaseURL: "https://daily-report-7196f-default-rtdb.firebaseio.com",
  projectId: "daily-report-7196f",
  storageBucket: "daily-report-7196f.firebasestorage.app",
  messagingSenderId: "760687344646",
  appId: "1:760687344646:web:03f6739ce3649bbdec1787"
});

var messaging = firebase.messaging();

messaging.onBackgroundMessage(function (payload) {
  var d = payload.data || {};
  var title = d.title || 'تذكير من نظام مزنة';
  var body = d.body || '';
  var link = d.link || './';
  return self.registration.showNotification(title, {
    body: body,
    icon: 'icon-192.png',
    badge: 'icon-192.png',
    dir: 'rtl',
    lang: 'ar',
    tag: d.tag || 'mozna-reminder',
    renotify: true,
    data: { link: link }
  });
});

self.addEventListener('notificationclick', function (event) {
  event.notification.close();
  var link = (event.notification.data && event.notification.data.link) || './';
  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then(function (list) {
      for (var i = 0; i < list.length; i++) {
        if (list[i].url.indexOf(link.split('#')[0]) === 0 && 'focus' in list[i]) return list[i].focus();
      }
      if (clients.openWindow) return clients.openWindow(link);
    })
  );
});
