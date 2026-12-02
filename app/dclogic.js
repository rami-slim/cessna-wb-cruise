// Base class the design logic extends. runtime.js sets DCLogic.onChange to save and redraw.
window.DCLogic = function DCLogic(props) { this.props = props || {}; };
window.DCLogic.prototype.setState = function (partial) {
  var p = typeof partial === 'function' ? partial(this.state) : partial;
  Object.assign(this.state, p);
  if (window.DCLogic.onChange) window.DCLogic.onChange(this);
};
