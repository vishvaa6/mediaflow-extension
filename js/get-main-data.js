(function () {
  function getDeepValue(obj, path) {
    if (!path) return undefined;
    const keys = path.split('.');
    return keys.reduce((accumulator, key) => {
      if (accumulator === undefined || accumulator === null) {
        return undefined;
      }
      return accumulator[key];
    }, obj);
  }
  let finalValue = undefined;
  try {
    const datapathEl = document.querySelector('#main-inject-js');
    const dPath = datapathEl?.getAttribute('data-path') || '';
    finalValue = getDeepValue(window, dPath);
  } catch (e) {}
  window.postMessage({
    type: 'main-window-data',
    data: finalValue,
  });
})();
