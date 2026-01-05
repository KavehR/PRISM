class EventEmitter {
    on(name, callback, ctx) {
      var e = this.e || (this.e = {});

      (e[name] || (e[name] = [])).push({
        fn: callback,
        ctx: ctx
      });

      return this;
    }

    once(name, callback, ctx) {
      var self = this;
      function listener () {
        self.off(name, listener);
        callback.apply(ctx, arguments);
      };

      listener._ = callback
      return this.on(name, listener, ctx);
    }

    emit(name) {
      var data = [].slice.call(arguments, 1);
      var evtArr = ((this.e || (this.e = {}))[name] || []).slice();
      var i = 0;
      var len = evtArr.length;

      for (i; i < len; i++) {
        evtArr[i].fn.apply(evtArr[i].ctx, data);
      }

      return this;
    }

    off(name, callback) {
      var e = this.e || (this.e = {});
      var evts = e[name];
      var liveEvents = [];

      if (evts && callback) {
        for (var i = 0, len = evts.length; i < len; i++) {
          if (evts[i].fn !== callback && evts[i].fn._ !== callback)
            liveEvents.push(evts[i]);
        }
      }

      // Remove event from queue to prevent memory leak
      // Suggested by https://github.com/lazd
      // Ref: https://github.com/scottcorgan/tiny-emitter/commit/c6ebfaa9bc973b33d110a84a307742b7cf94c953#commitcomment-5024910

      (liveEvents.length)
        ? e[name] = liveEvents
        : delete e[name];

      return this;
    }
}

class Handler {

    constructor(Grapick, position = 0, color = 'black', select = 1, opts = {}) {
      Grapick.getHandlers().push(this);
      this.gp = Grapick;
      this.position = position;
      this.color = color;
      this.selected = 0;
      this.render();
      select && this.select(opts);
    }
  
    toJSON() {
      return {
        position: this.position,
        selected: this.selected,
        color: this.color,
      };
    }
  
    /**
     * Set color
     * @param {string} color Color string, eg. red, #123, 'rgba(30,87,153,1)', etc..
     * @param {Boolean} complete Indicates if the action is complete
     * @example
     * handler.setColor('red');
     */
    setColor(color, complete = 1) {
      this.color = color;
      this.emit('handler:color:change', this, complete);
    }
  
    /**
     * Set color
     * @param {integer} position Position integer in percentage, eg. 20, 50, 100
     * @param {Boolean} complete Indicates if the action is complete
     * @example
     * handler.setPosition(55);
     */
    setPosition(position, complete = 1) {
      const el = this.getEl();
      this.position = position;
      el && (el.style.left = `${position}%`);
      this.emit('handler:position:change', this, complete);
    }
  
    /**
     * Get color of the handler
     * @return {string} Color string
     */
    getColor() {
      return this.color;
    }
  
    /**
     * Get position of the handler
     * @return {integer} Position integer
     */
    getPosition() {
      const { position, gp } = this;
      const { onValuePos } = gp.options;
      return isFunction(onValuePos) ? onValuePos(position) : position;
    }
  
    /**
     * Indicates if the handler is the selected one
     * @return {Boolean}
     */
    isSelected() {
      return !!this.selected;
    }
  
    /**
     * Get value of the handler
     * @return {string}
     * @example
     * handler.getValue(); // -> `black 0%`
     */
    getValue() {
      return `${this.getColor()} ${this.getPosition()}%`;
    }
  
    /**
     * Select the current handler and deselect others
     * @param {Object} [options={}] Options
     * @param {Boolean} [options.keepSelect=false] Avoid deselecting other handlers
     */
    select(opts = {}) {
      const el = this.getEl();
      const handlers = this.gp.getHandlers();
      !opts.keepSelect && handlers.forEach(handler => handler.deselect());
      this.selected = 1;
      const clsNameSel = this.getSelectedCls();
      el && (el.className += ` ${clsNameSel}`);
      this.emit('handler:select', this);
    }
  
    /**
     * Deselect the current handler
     */
    deselect() {
      const el = this.getEl();
      this.selected = 0;
      const clsNameSel = this.getSelectedCls();
      el && (el.className = el.className.replace(clsNameSel, '').trim());
      this.emit('handler:deselect', this);
    }
  
    getSelectedCls() {
      const pfx = this.gp.options.pfx;
      return `${pfx}-handler-selected`;
    }
  
    /**
     * Remove the current handler
     * @param {Object} [options={}] Options
     * @param {Boolean} [options.silent] Don't trigger events
     * @return {Handler} Removed handler (itself)
     */
    remove(options = {}) {
      const { cpFn } = this;
      const el = this.getEl();
      const handlers = this.gp.getHandlers();
      const removed = handlers.splice(handlers.indexOf(this), 1)[0];
      el && el.parentNode.removeChild(el);
      !options.silent && this.emit('handler:remove', removed);
      isFunction(cpFn) && cpFn(this);
      ['el', 'gp'].forEach(i => this[i] = 0);
      return removed;
    }
  
    /**
     * Get handler element
     * @return {HTMLElement}
     */
    getEl() {
      return this.el;
    }

    convertRange( value, r1, r2 ) { 
      //console.log(r2);
      return ( value - r1[ 0 ] ) * ( r2[ 1 ] - r2[ 0 ] ) / ( r1[ 1 ] - r1[ 0 ] ) + r2[ 0 ];
    }
  
    initEvents() {
      const eventDown = 'touchstart mousedown';
      const eventMove = 'touchmove mousemove';
      const eventUp = 'touchend mouseup';
      const el = this.getEl();
      const previewEl = this.gp.previewEl;
      const options = this.gp.options;
      const min = options.min;
      const max = options.max;
      const closeEl = el.querySelector('[data-toggle=handler-close]');
      const colorContEl = el.querySelector('[data-toggle=handler-color-c]');
      const colorWrapEl = el.querySelector('[data-toggle=handler-color-wrap]');
      const colorEl = el.querySelector('[data-toggle=handler-color]');
      const dragEl = el.querySelector('[data-toggle=handler-drag]');
      const upColor = (ev, complete = 1)  => {
        const { value } = ev.target;
        this.setColor(value, complete);
        colorWrapEl && (colorWrapEl.style.backgroundColor = value);
      }
      colorContEl && on(colorContEl, 'click', e => {e.stopPropagation();});
      closeEl && on(closeEl, 'click', e => {
        e.stopPropagation();
        this.remove()
      });
      if (colorEl) {
        on(colorEl, 'change', upColor);
        on(colorEl, 'input', ev => upColor(ev, 0));
      }
  
      if (dragEl) {
        let pos = 0;
        let posInit = 0;
        let dragged = 0;
        const elDim = {};
        const startPos = {};
        const deltaPos = {};
        const axis = 'x';
        const drag = e => {
          const evP = getPointerEvent(e);
          dragged = 1;
          deltaPos.x = evP.clientX - startPos.x;
          deltaPos.y = evP.clientY - startPos.y;
          pos = (axis == 'x' ? deltaPos.x : deltaPos.y) * 100;
          pos = pos / (axis == 'x' ? elDim.w : elDim.h);
          pos = posInit + pos;
          pos = pos < min ? min : pos;
          pos = pos > max ? max : pos;
          this.setPosition(pos, 0);
          this.emit('handler:drag', this, pos);

          const sign = Math.sign(this.convertRange(pos, [0,100], [this.gp.options.minValue, this.gp.options.maxValue]));

          //console.log(sign);
          
          //dragEl.firstChild.innerHTML = sign * (pos * (this.gp.options.rangeSize / 100) + this.gp.options.minValue).toFixed(2)+"_"+this.gp.options.unit;

          dragEl.firstChild.innerHTML = sign * (pos * (this.gp.options.rangeSize / 100) + this.gp.options.minValue).toFixed(2);

          //dragEl.firstChild.innerHTML = "<input type='text' value='"+(pos * 65.8236).toFixed(2)+"'  onkeypress='this.style.width = ((this.value.length + 1) * 8) + \"px\";' style='font-family:Gotham, Helvetica, Arial, sans-serif;background: transparent; border: none;position:absolute; top:-13px; left:0px;border-radius:4px; color:#BBF;font-size:10px;'><div style='position:absolute; top:14px; left:125px;border-radius:4px;'>"+this.gp.options.unit+"</div>";
 /*         

          dragEl.firstChild.onclick = function(){
            dragEl.firstChild.innerHTML = "<input type='text' size='12' value='"+(pos * 65.8236).toFixed(2)+"' style='position:absolute; top:4px; left:25px;border-radius:4px;'><div style='position:absolute; top:14px; left:125px;border-radius:4px;'>"+this.gp.options.unit+"</div>";
          };
*/
/*
          else{

            dragEl.firstChild.innerHTML = "<input type='text' size='12' value='"+(pos * 65.8236).toFixed(2)+"' style='position:absolute; top:4px; left:25px;border-radius:4px;'><div style='position:absolute; top:14px; left:125px;border-radius:4px;'>"+this.gp.options.unit+"</div>";
            dragEl.firstChild.firstChild.onfocus = function(){stopDrag(e);};
            dragEl.firstChild.onfocusout = function(){ 
              alert('zob');  
              dragEl.firstChild.firstChild.remove();         
              dragEl.firstChild.innerHTML = (pos * 65.8236).toFixed(2)+this.gp.options.unit;
            };

          }
*/

          // In case the mouse button was released outside of the window
          isDef(e.button) && e.which === 0 && stopDrag(e);
        };
        const stopDrag = e => {
          off(document, eventMove, drag);
          off(document, eventUp, stopDrag);
          if (!dragged) {
            return;
          }
          dragged = 0;
          this.setPosition(pos);
          this.emit('handler:drag:end', this, pos);
        };
        const initDrag = e => {
          //Right or middel click
          if (isDef(e.button) && e.button !== 0) {
            return;
          }
          this.select();
          const evP = getPointerEvent(e);
          posInit = this.position;
          elDim.w = previewEl.clientWidth;
          elDim.h = previewEl.clientHeight;
          startPos.x = evP.clientX;
          startPos.y = evP.clientY;
          on(document, eventMove, drag);
          on(document, eventUp, stopDrag);
          this.emit('handler:drag:start', this);
        };
  
        on(dragEl, eventDown, initDrag);
        on(dragEl, 'click', e => e.stopPropagation());
      }
    }
  
    emit() {
      this.gp.emit(...arguments);
    }
  
    /**
     * Render the handler
     * @return {HTMLElement} Rendered element
     */
    render() {
      const gp = this.gp;
      const opt = gp.options;
      const previewEl = gp.previewEl;
      const colorPicker = gp.colorPicker;
      const pfx = opt.pfx;
      const colorEl = opt.colorEl;
      const color = this.getColor();
  
      if (!previewEl) {
        return;
      }
  
      const hEl = document.createElement('div');
      const style = hEl.style;
      const baseCls = `${pfx}-handler`;
      const rulerGradsCls = `${pfx}-rulerGrads`;
      const rulerGradsStep = `${pfx}-rulerGradsStep`;
      hEl.className = baseCls;

      


      var handlerValue = (this.position * (this.gp.options.rangeSize / 100) + this.gp.options.minValue).toFixed(4);// parseFloat(this.gp.options.minValue).toFixed(4);

      //console.log(handlerValue + parseFloat(this.gp.options.minValue));

      //console.log(this.gp.options.minValue); //<div class="${rulerGradsStep}"></div><div class="${baseCls}-drag" data-toggle="handler-drag"><div class="${rulerGradsCls}" contenteditable="true">`+ (handlerValue +this.gp.options.minValue)+`_`+this.gp.options.unit+`</div></div>
      hEl.innerHTML = `
        <div class="${baseCls}-close-c">
          <div class="${baseCls}-close" data-toggle="handler-close">&Cross;</div>
        </div>
        <div class="${rulerGradsStep}"></div><div class="${baseCls}-drag" data-toggle="handler-drag"><div class="${rulerGradsCls}" contenteditable="true">`+handlerValue+`</div></div>
        <div class="${baseCls}-cp-c" data-toggle="handler-color-c">
          ${colorEl || `
            <div class="${baseCls}-cp-wrap" data-toggle="handler-color-wrap" style="background-color: ${color};position:absolute; bottom:-40px;">
              <input type="color" data-toggle="handler-color" value="${color}">
            </div>`}
        </div>
      `;

     var childNode = hEl.querySelector('.'+`${rulerGradsCls}`);

      //console.log(childNode);

      childNode && on(childNode, 'keypress', e => {

        if(e.keyCode == 13)
        {

          e.preventDefault();
          e.stopPropagation();

          var newPos = parseFloat(childNode.innerHTML) / (this.gp.options.rangeSize / 100);

          this.setPosition(newPos, 0);

        }
        if(!isFinite(e.key) && e.keyCode != 46)
        {
          //childNode.innerHTML = childNode.innerHTML.replace(/[^0-9]/g,'');
          e.preventDefault();
          e.stopPropagation();

        }
        if(e.keyCode == 46){

            var caretPos = 0,
            sel, range;
          if (window.getSelection) {
            sel = window.getSelection();
            if (sel.rangeCount) {
              range = sel.getRangeAt(0);
              if (range.commonAncestorContainer.parentNode == childNode) {
                caretPos = range.endOffset;
              }
            }
          } else if (document.selection && document.selection.createRange) {
            range = document.selection.createRange();
            if (range.parentElement() == childNode) {
              var tempEl = document.createElement("span");
              childNode.insertBefore(tempEl, childNode.firstChild);
              var tempRange = range.duplicate();
              tempRange.moveToElementText(tempEl);
              tempRange.setEndPoint("EndToEnd", range);
              caretPos = tempRange.text.length;
            }
          }


          e.preventDefault();
          e.stopPropagation();


          childNode.innerHTML = childNode.innerHTML.split('.').join("");


          childNode.innerHTML = childNode.innerHTML.substring(0, caretPos) + "." + childNode.innerHTML.substring(caretPos, childNode.innerHTML.length);

          
          //childNode.innerHTML = [childNode.innerHTML.slice(0, childNode.selectionStart), ".", childNode.innerHTML.slice(childNode.selectionStart)].join('');

          
        }
          

//console.log(e);

      });


      style.position = 'absolute';
      style.top = 0;
      style.left = `${this.position}%`;
      previewEl.appendChild(hEl);
      this.el = hEl;
      this.initEvents();
      this.cpFn = colorPicker && colorPicker(this);
      return hEl;
    }
  }
  
function on(el, ev, fn) {
    ev = ev.split(/\s+/);
  
    for (let i = 0; i < ev.length; ++i) {
      el.addEventListener(ev[i], fn);
    }
  }
  
function off(el, ev, fn) {
    ev = ev.split(/\s+/);
  
    for (let i = 0; i < ev.length; ++i) {
      el.removeEventListener(ev[i], fn);
    }
  }
  
const isFunction = fn => typeof fn === 'function';
  
const isDef = val => typeof val !== 'undefined';
  
const getPointerEvent = ev => (ev.touches && ev.touches[0]) || ev;

const comparator = (l, r) => {
  return l.position - r.position;
}

const typeName = name => `${name}-gradient(`;

/**
 * Main Grapick class
 * @extends EventEmitter
 */
class Grapick extends EventEmitter {
  
  constructor(options = {}) {
    super();
    const pfx = 'grp';
    options = Object.assign({}, options);
    const defaults = {
      // Class prefix
      pfx,

      // HTMLElement/query string on which the gradient input will be attached
      el: `.${pfx}`,

      // Element to use for the custom color picker, eg. '<div class="my-custom-el"></div>'
      // Will be added inside the color picker container
      colorEl: '',

      // Minimum handler position, default: 0
      min: 0,

      // Maximum handler position, default: 100
      max: 100,

      // Any supported gradient direction: '90deg' (default), 'top', 'bottom', 'right', '135deg', etc.
      direction: '90deg',

      // Gradient type, available options: 'linear' (default) | 'radial' | 'repeating-linear' | 'repeating-radial'
      type: 'linear',

      // Gradient input height, default: '30px'
      height: '30px',

      // Gradient input width, default: '100%'
      width: '100%',

      // Default empty color (when you click on an empty color picker)
      emptyColor: '#000',

      // parameter unit

      unit: 'm',

      minValue: -6582.36,

      maxValue: 0,

      rangeSize: 6582.36,

      // Format handler position value, default (to avoid floats): val => parseInt(val)
      onValuePos: val => parseInt(val),
    };
    

    for (let name in defaults) {
      if (!(name in options))
        options[name] = defaults[name];
    }
    
    let el = options.el;
    el = typeof el == 'string' ? document.querySelector(el) : el;

    

    if (!(el instanceof HTMLElement)) {
      throw `Element not found, given ${el}`;
    }

    
    this.el = el;
    this.handlers = [];
    this.options = options;
    this.on('handler:color:change', (h, c) => this.change(c));
    this.on('handler:position:change', (h, c) => this.change(c));
    this.on('handler:remove', h => this.change(1));
    this.on('handler:add', h => this.change(1));
    this.render();
  }



  /**
   * Destroy Grapick
   */
  destroy() {
    this.clear();
    this.e = {}; // Clear all events;
    [ // Clear the state
      'el', 'handlers', 'options', 'colorPicker',
    ].forEach(i => this[i] = 0);
    [ // Remove DOM elements
      'previewEl', 'wrapperEl', 'sandEl',
    ].forEach(key => {
      const el = this[key];
      el && el.parentNode && el.parentNode.removeChild(el);
      delete this[key];
    });


  }


  /**
   * Set custom color picker
   * @param {Object} cp Color picker interface
   * @example
   * const gp = new Grapick({
   *  el: '#gp',
   *  colorEl: '<input id="colorpicker"/>'
   * });
   * gp.setColorPicker(handler => {
   *    const colorEl = handler.getEl().querySelector('#colorpicker');
   *
   *    // Or you might face something like this
   *    colorPicker({
   *      el: colorEl,
   *      startColoer: handler.getColor(),
   *      change(color) {
   *        handler.setColor(color);
   *      }
   *    });
   *
   *    // jQuery style color picker
   *    $(colorEl).colorPicker2({...}).on('change', () => {
   *      handler.setColor(this.value);
   *    })
   *
   *    // In order to avoid memory leaks, return a function and call there
   *    // the destroy method of you color picker instance
   *    return () => {
   *      // destroy your color picker instance
   *    }
   * })
   */
  setColorPicker(cp) {
    this.colorPicker = cp;
  }


  /**
   * Get the complete style value
   * @return {string}
   * @example
   * const ga = new Grapick({...});
   * ga.addHandler(0, '#000');
   * ga.addHandler(55, 'white');
   * console.log(ga.getValue());
   * // -> `linear-gradient(left, #000 0%, white 55%)`
   */
  getValue(type, angle) {
    const color = this.getColorValue();
    const tp = type || this.getType();
    const defDir = ['top', 'left', 'bottom', 'right', 'center'];
    let ang = angle || this.getDirection();

    if (
      ['linear', 'repeating-linear'].indexOf(tp) >= 0
      && defDir.indexOf(ang) >= 0
    ) {
      ang = ang === 'center' ? 'to right' : `to ${ang}`;
    }

    if (
      ['radial', 'repeating-radial'].indexOf(tp) >= 0
      && defDir.indexOf(ang) >= 0
    ) {
      ang = `circle at ${ang}`;
    }

    return color ? `${tp}-gradient(${ang}, ${color})` : '';
  }


  /**
   * Get the gradient value with the browser prefix if necessary.
   * The usage of this method is deprecated (noticed weird behaviors in modern browsers).
   * @return {string}
   * @deprecated
   */
  getSafeValue(type, angle) {
    const previewEl = this.previewEl;
    const value = this.getValue(type, angle);
    !this.sandEl && (this.sandEl = document.createElement('div'))

    if (!previewEl || !value) {
      return '';
    }

    const style = this.sandEl.style;
    const values = [value, ...this.getPrefixedValues(type, angle)];
    let val;

    for (let i = 0; i < values.length; i++) {
      val = values[i];
      style.backgroundImage = val;

      if (style.backgroundImage == val) {
          break;
      }
    }

    return style.backgroundImage;
  }


   /**
    * Parse and apply the value to the picker
    * @param {string} value Any valid gradient string
    * @param {Object} [options={}] Options
    * @param {Boolean} [options.silent] Don't trigger events
    * @example
    * ga.setValue('linear-gradient(90deg, rgba(18, 215, 151, 0.75) 31.25%, white 85.1562%)');
    * ga.setValue('-webkit-radial-gradient(left, red 10%, blue 85%)');
    */
  setValue(value = '', options = {}) {

    let type = this.type;
    let direction = this.direction;
    let start = value.indexOf('(') + 1;
    let end = value.lastIndexOf(')');
    let gradients = value.substring(start, end);
    const values = gradients.split(/,(?![^(]*\)) /);
    this.clear(options);


    if (!gradients) {
      this.updatePreview();
      return;
    }

    if (values.length > 2) {
      direction = values.shift();
    }

    let typeFound;
    const types = ['repeating-linear', 'repeating-radial', 'linear', 'radial'];
    types.forEach(name => {
      if (value.indexOf(typeName(name)) > -1 && !typeFound) {
        typeFound = 1;
        type = name;
      }
    })

    this.setDirection(direction, options);
    this.setType(type, options);
    values.forEach(value => {
      const hdlValues = value.split(' ');
      const position = parseFloat(hdlValues.pop());
      const color = hdlValues.join('');
      this.addHandler(position, color, 0, options);
    })
    this.updatePreview();
  }






  /**
   * Get only colors value
   * @return {string}
   * @example
   * const ga = new Grapick({...});
   * ga.addHandler(0, '#000');
   * ga.addHandler(55, 'white');
   * console.log(ga.getColorValue());
   * // -> `#000 0%, white 55%`
   */
  getColorValue() {
    let handlers = this.handlers;
    handlers.sort(comparator);
    handlers = handlers.length == 1 ? [handlers[0], handlers[0]] : handlers;
    return handlers.map(handler => handler.getValue()).join(', ');
  }


  /**
   * Get an array with browser specific values
   * @return {Array}
   * @example
   * const ga = new Grapick({...});
   * ga.addHandler(0, '#000');
   * ga.addHandler(55, 'white');
   * console.log(ga.getPrefixedValues());
   * // -> [
   *  "-moz-linear-gradient(left, #000 0%, white 55%)",
   *  "-webkit-linear-gradient(left, #000 0%, white 55%)"
   *  "-o-linear-gradient(left, #000 0%, white 55%)"
   * ]
   */
  getPrefixedValues(type, angle) {
    const value = this.getValue(type, angle);
    return ['-moz-', '-webkit-', '-o-', '-ms-'].map(prefix =>
      `${prefix}${value}`);
  }


  /**
   * Trigger change
   * @param {Boolean} complete Indicates if the change is complete (eg. while dragging is not complete)
   * @param {Object} [options={}] Options
   * @param {Boolean} [options.silent] Don't trigger events
   */
  change(complete = 1, options = {}) {
    this.updatePreview();
    !options.silent && this.emit('change', complete);
    // TODO can't make it work with jsdom
    //timerChange && clearTimeout(timerChange);
    //timerChange = setTimeout(() => this.emit('change', complete), 0);
  }


  /**
   * Set gradient direction, eg. 'top', 'left', 'bottom', 'right', '90deg', etc.
   * @param {string} direction Any supported direction
   * @param {Object} [options={}] Options
   * @param {Boolean} [options.silent] Don't trigger events
   */
  setDirection(direction, options = {}) {
    this.options.direction = direction;
    const { complete = 1 } = options;
    this.change(complete, options);
  }

  setRange(value = '', options = {}) {

    //console.log(this.handlers[this.handlers.length-1]);

    

    

    this.options.min = 0;
    this.options.max = 100;
    this.options.minValue = value[0];
    this.options.maxValue = value[1];
    this.options.rangeSize = value[2];

    var handler = $(this.handlers[0]);

    handler[0].el.childNodes[4].childNodes[0].childNodes[0].data = value[0].toFixed(4);

    handler = $(this.handlers[this.handlers.length-1]);

    handler[0].el.childNodes[4].childNodes[0].childNodes[0].data = value[1].toFixed(4);

    //console.log(handler[0].el.childNodes[4].childNodes[0].childNodes[0].data);

    //console.log($(this));
    

    const { complete = 1 } = options;
    this.change(complete, options);

  }

  /**
   * Set gradient direction, eg. 'top', 'left', 'bottom', 'right', '90deg', etc.
   * @param {string} direction Any supported direction
   */
  getDirection() {
    return this.options.direction;
  }


  /**
   * Set gradient type, available options: 'linear' or 'radial'
   * @param {string} direction Any supported direction
   * @param {Object} [options={}] Options
   * @param {Boolean} [options.silent] Don't trigger events
   */
  setType(type, options = {}) {
    this.options.type = type;
    const { complete = 1 } = options;
    this.change(complete, options);
  }


  /**
   * Get gradient type
   * @return {string}
   */
  getType() {
    return this.options.type;
  }


  /**
   * Add gradient handler
   * @param {integer} position Position integer in percentage
   * @param {string} color Color string, eg. red, #123, 'rgba(30,87,153,1)', etc..
   * @param {Boolean} select Select the handler once it's added
   * @param {Object} [options={}] Handler options
   * @param {Boolean} [options.silent] Don't trigger events
   * @return {Object} Handler object
   */
  addHandler(position, color, select = 1, options = {}) {
    const handler = new Handler(this, position, color, select, options);
    !options.silent && this.emit('handler:add', handler);
    return handler;
  }


  /**
   * Get handler by index
   * @param  {integer} index
   * @return {Object}
   */
  getHandler(index) {
    return this.handlers[index];
  }


  /**
   * Get all handlers
   * @return {Array}
   */
  getHandlers() {
    return this.handlers;
  }


  /**
   * Remove all handlers
   * @param {Object} [options={}] Options
   * @param {Boolean} [options.silent] Don't trigger events
   * @example
   * ga.clear();
   * // Don't trigger events
   * ga.clear({silent: 1});
   */
  clear(options = {}) {
    const handlers = this.handlers;

    for (var i = handlers.length - 1; i >= 0; i--) {
       handlers[i].remove(options);
    }
  }


  /**
   * Return selected handler if one exists
   * @return {Handler|null}
   */
  getSelected() {
    const handlers = this.getHandlers();

    for (let i = 0; i < handlers.length; i++) {
      let handler = handlers[i];

      if (handler.isSelected()) {
        return handler;
      }
    }

    return null;
  }


  /**
   * Update preview element
   */
  updatePreview() {
    const previewEl = this.previewEl;
    previewEl && (previewEl.style.backgroundImage = this.getValue('linear', 'to right'));
  }


  initEvents() {
    const pEl = this.previewEl;
    pEl && on(pEl, 'click', e => {
      // First of all, find a position of the click in percentage
      const opt = this.options;
      const { min, max } = opt;
      const elDim = {
        w: pEl.clientWidth,
        h: pEl.clientHeight,
      };
      const x = e.offsetX - pEl.clientLeft;
      const y = e.offsetY - pEl.clientTop;
      const percentage = x / elDim.w * 100;
/*
      console.log(opt);
      console.log(percentage);
    */  
      if (
        percentage > max || percentage < min ||
        y > elDim.h || y < 0
      ) {
        
        return;
      }

      

      // Now let's find the pixel color by using the canvas
      let canvas = document.createElement('canvas');
      let context = canvas.getContext('2d');
      canvas.width = elDim.w;
      canvas.height = elDim.h;
      let grad = context.createLinearGradient(0, 0, elDim.w, elDim.h);
      this.getHandlers().forEach(h => grad.addColorStop(h.position/100, h.color));
      context.fillStyle = grad;
      context.fillRect(0, 0, canvas.width, canvas.height);
      canvas.style.background = 'black';
      const rgba = canvas.getContext('2d').getImageData(x, y, 1, 1).data;
      const color = `rgba(${rgba[0]}, ${rgba[1]}, ${rgba[2]}, ${rgba[3]})`;
      const fc = color == 'rgba(0, 0, 0, 0)' ? opt.emptyColor : color;
      this.addHandler(percentage, fc);
    });
  }


  /**
   * Render the gradient picker
   */
  render() {
    const opt = this.options;
    const el = this.el;
    const pfx = opt.pfx;
    const height = opt.height;
    const width = opt.width;

    if (!el) {
      return;
    }

    const wrapperCls = `${pfx}-wrapper`;
    const previewCls = `${pfx}-preview`;
    const rulerCls = `${pfx}-ruler`;
    el.innerHTML = `
      <div class="${wrapperCls}">
        <div class="${previewCls}"></div>
        <div class="${rulerCls}"></div>
      </div>
    `;
    const wrapperEl = el.querySelector(`.${wrapperCls}`);
    const previewEl = el.querySelector(`.${previewCls}`);
    const styleWrap = wrapperEl.style;
    styleWrap.position = 'relative';
    this.wrapperEl = wrapperEl;
    this.previewEl = previewEl;

    if (height) {
      styleWrap.height = height;
    }

    if (width) {
      styleWrap.width = width;
    }

    this.initEvents();
    this.updatePreview();
  }
}
