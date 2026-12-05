const styles = new WeakMap();

export function prepareRegistration(document = globalThis.document) {
  let stylesheet = styles.get(document);
  if (!stylesheet) {
    stylesheet = new Promise((resolve, reject) => {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = 'assets/css/hometown-picker.css?v=20261101';
      link.onload = resolve;
      link.onerror = () => {
        link.remove();
        styles.delete(document);
        reject(Error('Registration styles unavailable.'));
      };
      document.head.append(link);
    });
    styles.set(document, stylesheet);
  }
  return Promise.all([stylesheet, import('../location/HometownPickerController.js?v=20261101')]);
}
